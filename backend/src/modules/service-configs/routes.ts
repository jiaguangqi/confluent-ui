import type { FastifyInstance } from "fastify";
import { isIP } from "node:net";
import { z } from "zod";
import { AppError } from "../../shared/errors.js";
import type { ServiceConfigDraftInput } from "./repository.js";

type Store = {
  list: () => Promise<unknown[]>;
  createValidatedDraft: (key: string, input: ServiceConfigDraftInput) => Promise<unknown | null>;
};

type PxeRootCredentialService = {
  status: () => Promise<{ group: string; configured: boolean }>;
  configure: (password: string) => Promise<{ group: string; configured: boolean }>;
};

export type ServiceManagementService = {
  check: (key: string) => Promise<unknown>;
  control: (key: string, action: "start" | "stop" | "restart") => Promise<unknown>;
  remediate: (key: string, remediation: "disable-dhcp-conflicts") => Promise<unknown>;
  apply: (key: string, version: number) => Promise<unknown>;
};

const serviceNames: Record<string, string> = {
  confluent: "Confluent",
  "pxe-dhcp": "PXE DHCP",
  tftp: "TFTP",
  http: "安装内容分发",
  dns: "DNS",
  ntp: "NTP",
  rsyslog: "rsyslog",
  postgresql: "PostgreSQL"
};

const list = z.array(z.string().trim().min(1).max(255)).max(32);
const interfaceList = z.array(z.string().trim().regex(/^[a-zA-Z0-9_.:-]{1,64}$/)).min(1).max(32);
const ipList = z.array(z.string().trim().refine((value) => isIP(value) > 0, "必须填写有效的 IP 地址")).max(8);
const optionalIpv4 = z.string().trim().refine((value) => value === "" || isIP(value) === 4, "必须填写有效的 IPv4 地址");
const serviceSchemas: Record<string, z.ZodType<Record<string, unknown>>> = {
  confluent: z.object({ publicBaseUrl: z.string().url(), profileRoot: z.string().startsWith("/").max(512) }),
  "pxe-dhcp": z.object({
    interfaces: interfaceList,
    dnsServers: ipList,
    defaultGateway: optionalIpv4,
    enableLegacyPxe: z.boolean(),
    initializeTftp: z.boolean()
  }),
  tftp: z.object({ rootPath: z.string().startsWith("/").max(512) }),
  http: z.object({ documentRoot: z.string().startsWith("/").max(512), listenPort: z.number().int().min(1).max(65535) }),
  dns: z.object({ localDomain: z.string().trim().min(1).max(253), forwarders: list.min(1), listenAddresses: list }),
  ntp: z.object({ servers: list.min(1), allowNetworks: list }),
  rsyslog: z.object({ transport: z.enum(["udp", "tcp", "both"]), listenPort: z.number().int().min(1).max(65535), allowedNetworks: list, storagePath: z.string().startsWith("/").max(512) })
};

const draftSchema = z.object({
  config: z.record(z.string(), z.unknown()),
  changeSummary: z.string().trim().min(4).max(500)
});

const rootCredentialSchema = z.object({
  password: z.string().min(12).max(512),
  confirmPassword: z.string().min(12).max(512)
}).refine((value) => value.password === value.confirmPassword, { message: "两次输入的 root 密码不一致", path: ["confirmPassword"] });

const actionSchema = z.object({
  action: z.enum(["start", "stop", "restart"]),
  confirmText: z.string().trim().max(64)
});

const applySchema = z.object({ confirmText: z.string().trim().max(64) });
const remediationSchema = z.object({ confirmText: z.string().trim().max(64) });
const serviceRemediations: Record<string, Set<string>> = {
  dns: new Set(["disable-dhcp-conflicts"])
};

function requireHttps(headers: Record<string, unknown>) {
  if (String(headers["x-forwarded-proto"] || "").toLowerCase() !== "https") {
    throw new AppError(426, "HTTPS_REQUIRED", "服务配置和状态变更只能通过 HTTPS 执行。");
  }
}

function requireService(key: string) {
  const name = serviceNames[key];
  if (!name) throw new AppError(404, "SERVICE_NOT_FOUND", "服务不存在。");
  return name;
}

export function registerServiceConfigRoutes(app: FastifyInstance, store?: Store, pxeRootCredentialService?: PxeRootCredentialService, management?: ServiceManagementService) {
  app.get("/api/v2/service-configs", async () => ({ success: true, data: await (store?.list() || Promise.resolve([])), message: "服务配置版本已加载" }));
  app.get("/api/v2/service-configs/confluent/pxe-root-credential", async () => {
    if (!pxeRootCredentialService) throw new AppError(503, "PXE_ROOT_CREDENTIAL_SERVICE_UNAVAILABLE", "PXE 安装凭据服务暂时不可用。");
    return { success: true, data: await pxeRootCredentialService.status(), message: "PXE 安装 root 密码状态已加载" };
  });
  app.post("/api/v2/service-configs/confluent/pxe-root-credential", async (request) => {
    if (!pxeRootCredentialService) throw new AppError(503, "PXE_ROOT_CREDENTIAL_SERVICE_UNAVAILABLE", "PXE 安装凭据服务暂时不可用。");
    if (String(request.headers["x-forwarded-proto"] || "").toLowerCase() !== "https") throw new AppError(426, "HTTPS_REQUIRED", "PXE 安装 root 密码只能通过 HTTPS 保存。");
    const parsed = rootCredentialSchema.safeParse(request.body);
    if (!parsed.success) throw new AppError(400, "VALIDATION_ERROR", "root 密码至少 12 位，且两次输入必须一致。", { fields: parsed.error.flatten().fieldErrors });
    return { success: true, data: await pxeRootCredentialService.configure(parsed.data.password), message: "PXE 安装 root 密码已写入 Confluent 全局节点组" };
  });
  app.post<{ Params: { key: string } }>("/api/v2/service-configs/:key/drafts", async (request, reply) => {
    if (!store) throw new AppError(503, "SERVICE_CONFIG_STORE_UNAVAILABLE", "服务配置数据库暂时不可用。");
    const body = draftSchema.safeParse(request.body);
    const configSchema = serviceSchemas[request.params.key];
    if (!configSchema) throw new AppError(400, "SERVICE_CONFIG_UNSUPPORTED", "该服务当前只提供健康监控，不允许在页面中修改配置。");
    if (!body.success) throw new AppError(400, "VALIDATION_ERROR", "请填写变更说明并检查配置字段。", { fields: body.error.flatten().fieldErrors });
    const config = configSchema.safeParse(body.data.config);
    if (!config.success) throw new AppError(400, "VALIDATION_ERROR", "服务配置校验未通过，请检查地址、端口、路径和列表字段。", { fields: config.error.flatten().fieldErrors });
    const value = await store.createValidatedDraft(request.params.key, { config: config.data, changeSummary: body.data.changeSummary, createdBy: request.session?.user || "unknown" });
    if (!value) throw new AppError(404, "SERVICE_NOT_FOUND", "服务不存在。");
    reply.code(201);
    return { success: true, data: value, message: "配置草稿已保存并通过格式校验，尚未应用到系统" };
  });
  app.post<{ Params: { key: string } }>("/api/v2/service-configs/:key/check", async (request) => {
    requireService(request.params.key);
    if (!management) throw new AppError(503, "SERVICE_MANAGEMENT_UNAVAILABLE", "服务管理代理暂时不可用。");
    return { success: true, data: await management.check(request.params.key), message: "服务配置检查完成" };
  });
  app.post<{ Params: { key: string } }>("/api/v2/service-configs/:key/actions", async (request) => {
    const name = requireService(request.params.key);
    requireHttps(request.headers);
    if (!management) throw new AppError(503, "SERVICE_MANAGEMENT_UNAVAILABLE", "服务管理代理暂时不可用。");
    const parsed = actionSchema.safeParse(request.body);
    if (!parsed.success) throw new AppError(400, "VALIDATION_ERROR", "服务操作参数不正确。");
    if (parsed.data.confirmText !== name) throw new AppError(400, "CONFIRMATION_MISMATCH", `请输入“${name}”确认操作。`);
    if (request.params.key === "pxe-dhcp" && parsed.data.action === "stop") {
      throw new AppError(400, "PXE_DHCP_STOP_NOT_ALLOWED", "PXE DHCP 由 Confluent 父服务提供，不能单独停止。请在确认没有部署任务后管理 Confluent 核心服务。");
    }
    const labels = { start: "启动", stop: "停止", restart: "重启" } as const;
    return { success: true, data: await management.control(request.params.key, parsed.data.action), message: `${name} ${labels[parsed.data.action]}操作已完成` };
  });
  app.post<{ Params: { key: string; remediation: string } }>("/api/v2/service-configs/:key/remediations/:remediation", async (request) => {
    const name = requireService(request.params.key);
    requireHttps(request.headers);
    if (!management) throw new AppError(503, "SERVICE_MANAGEMENT_UNAVAILABLE", "服务管理代理暂时不可用。");
    const body = remediationSchema.safeParse(request.body);
    if (!body.success) throw new AppError(400, "VALIDATION_ERROR", "修复确认信息不正确。");
    if (body.data.confirmText !== name) throw new AppError(400, "CONFIRMATION_MISMATCH", `请输入“${name}”确认修复。`);
    if (!serviceRemediations[request.params.key]?.has(request.params.remediation)) throw new AppError(400, "REMEDIATION_NOT_ALLOWED", "该服务不支持此自动修复方案。");
    return { success: true, data: await management.remediate(request.params.key, "disable-dhcp-conflicts"), message: `${name} 自动修复已完成` };
  });
  app.post<{ Params: { key: string; version: string } }>("/api/v2/service-configs/:key/versions/:version/apply", async (request) => {
    const name = requireService(request.params.key);
    requireHttps(request.headers);
    if (!management) throw new AppError(503, "SERVICE_MANAGEMENT_UNAVAILABLE", "服务管理代理暂时不可用。");
    const version = z.coerce.number().int().positive().safeParse(request.params.version);
    const body = applySchema.safeParse(request.body);
    if (!version.success || !body.success) throw new AppError(400, "VALIDATION_ERROR", "配置版本或确认信息不正确。");
    if (body.data.confirmText !== name) throw new AppError(400, "CONFIRMATION_MISMATCH", `请输入“${name}”确认应用配置。`);
    return { success: true, data: await management.apply(request.params.key, version.data), message: `${name} 配置 v${version.data} 已应用` };
  });
}

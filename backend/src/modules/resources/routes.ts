import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../shared/errors.js";
import type { NodeGroupInput, NodePlanningInput, NodeRoleInput } from "./repository.js";
import type { ResourceConsistencyService } from "./consistency-service.js";

export type ResourceRepository = {
  listNodes: () => Promise<unknown[]>;
  listGroups: () => Promise<unknown[]>;
  listRoles: () => Promise<unknown[]>;
  updateNode?: (id: string, input: NodePlanningInput) => Promise<unknown | null>;
  getNodeCredentialTarget?: (id: string) => Promise<{ id: string; name: string; bmcAddress: string } | null>;
  markBmcCredentialConfigured?: (id: string, input: { method: "ipmi" | "redfish"; privilege: "user" | "operator" | "administrator" }) => Promise<void>;
  markRootCredentialConfigured?: (id: string) => Promise<void>;
  createGroup?: (input: NodeGroupInput) => Promise<unknown>;
  updateGroup?: (id: string, input: NodeGroupInput) => Promise<unknown | null>;
  deleteGroup?: (id: string) => Promise<boolean>;
  createRole?: (input: NodeRoleInput) => Promise<unknown>;
  updateRole?: (id: string, input: NodeRoleInput) => Promise<unknown | null>;
  deleteRole?: (id: string) => Promise<boolean>;
};

type ResourceSyncService = {
  sync: () => Promise<{ nodes: number; groups: number; memberships: number }>;
};

type ResourceStatusService = {
  get: (force?: boolean) => Promise<unknown[]>;
};

type BmcCredentialService = {
  configure: (id: string, input: { method: "ipmi" | "redfish"; privilege: "user" | "operator" | "administrator"; username: string; password: string }) => Promise<unknown | null>;
};

type RootCredentialService = {
  configure: (id: string, password: string) => Promise<unknown | null>;
};

const groupName = z.string().trim().min(1).max(63).regex(/^[a-z0-9]+$/, "组名只允许小写字母和数字");
const groupSchema = z.object({
  name: groupName,
  description: z.string().trim().max(256).default(""),
  memberExpression: z.string().trim().max(1024).regex(/^[a-zA-Z0-9_,.\[\]-]*$/, "成员表达式包含不允许的字符").default("")
});
const roleSchema = z.object({
  slug: z.string().trim().min(2).max(63).regex(/^[a-z0-9][a-z0-9-]*$/, "角色标识只允许小写字母、数字和连字符"),
  name: z.string().trim().min(2).max(64),
  description: z.string().trim().max(256).default("")
});
const nodeSchema = z.object({
  purpose: z.string().trim().max(128).default(""),
  roleId: z.union([z.uuid(), z.literal("")]).default(""),
  groups: z.array(groupName).max(32).default([]).transform((values) => [...new Set(values)]),
  plannedIp: z.union([z.ipv4(), z.literal("")]).default(""),
  pxeMac: z.union([z.string().trim().toLowerCase().regex(/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/), z.literal("")]).default(""),
  bmcAddress: z.union([z.ipv4(), z.literal("")]).default(""),
  osProfile: z.string().trim().max(128).default(""),
  bootMode: z.enum(["uefi", "legacy"]).default("uefi")
});
const bmcCredentialSchema = z.object({
  username: z.string().min(1).max(128),
  password: z.string().min(1).max(512),
  method: z.enum(["ipmi", "redfish"]).default("ipmi"),
  privilege: z.enum(["user", "operator", "administrator"]).default("operator")
});
const rootCredentialSchema = z.object({
  password: z.string().min(12).max(512),
  confirmPassword: z.string().min(12).max(512)
}).refine((value) => value.password === value.confirmPassword, { message: "两次输入的 root 密码不一致", path: ["confirmPassword"] });

function parse<T>(schema: z.ZodType<T>, body: unknown, message: string): T {
  const result = schema.safeParse(body);
  if (!result.success) throw new AppError(400, "VALIDATION_ERROR", message, { fields: result.error.flatten().fieldErrors });
  return result.data;
}

function resourceError(error: unknown): never {
  const value = error as { code?: string; message?: string; missingGroups?: string[]; constraint?: string };
  if (value.code === "RESOURCE_GROUPS_MISSING") throw new AppError(409, "RESOURCE_GROUPS_MISSING", "所选节点组不存在，请先创建。", { missingGroups: value.missingGroups || [] });
  if (value.code === "RESOURCE_ROLE_MISSING") throw new AppError(409, "RESOURCE_ROLE_MISSING", "所选节点角色不存在，请刷新后重新选择。");
  if (value.code === "RESOURCE_GROUP_IN_USE") throw new AppError(409, "RESOURCE_GROUP_IN_USE", "节点组仍包含节点，请先调整节点分组后再删除。") ;
  if (value.code === "RESOURCE_ROLE_IN_USE") throw new AppError(409, "RESOURCE_ROLE_IN_USE", "角色仍分配给节点，请先解除分配后再删除。") ;
  if (value.code === "23505") {
    const evidence = `${value.constraint || ""} ${value.message || ""}`;
    if (/node group conflicts with node name|prevent_group_node_name_conflict/i.test(evidence)) {
      throw new AppError(409, "RESOURCE_CONFLICT", "节点组名不能与现有节点主机名相同。");
    }
    if (/node name conflicts with node group|prevent_node_group_name_conflict/i.test(evidence)) {
      throw new AppError(409, "RESOURCE_CONFLICT", "节点主机名不能与现有节点组名相同。");
    }
    if (/node_groups.*name/i.test(evidence)) throw new AppError(409, "RESOURCE_CONFLICT", "节点组名已经存在。");
    if (/node_roles.*slug/i.test(evidence)) throw new AppError(409, "RESOURCE_CONFLICT", "节点角色标识已经存在。");
    if (/node_interfaces_mac/i.test(evidence)) throw new AppError(409, "RESOURCE_CONFLICT", "PXE MAC 已绑定其他节点。");
    if (/node_interfaces_ipv4/i.test(evidence)) throw new AppError(409, "RESOURCE_CONFLICT", "业务 IP 已被其他节点使用。");
    if (/bmc_endpoints.*address/i.test(evidence)) throw new AppError(409, "RESOURCE_CONFLICT", "BMC/IPMI IP 已绑定其他节点。");
    throw new AppError(409, "RESOURCE_CONFLICT", "资源名称或唯一地址已经存在。") ;
  }
  if (value.code === "22P02") throw new AppError(400, "VALIDATION_ERROR", "IP 地址或 PXE MAC 格式不正确。");
  throw error;
}

export function registerResourceRoutes(
  app: FastifyInstance,
  dependencies: { resourceRepository?: ResourceRepository; resourceConsistencyService?: ResourceConsistencyService; resourceSyncService?: ResourceSyncService; resourceStatusService?: ResourceStatusService; bmcCredentialService?: BmcCredentialService; rootCredentialService?: RootCredentialService }
) {
  app.get("/api/v2/resources/nodes", async () => ({
    success: true,
    data: await (dependencies.resourceRepository?.listNodes() || Promise.resolve([])),
    message: "节点列表已加载"
  }));
  app.get("/api/v2/resources/groups", async () => ({
    success: true,
    data: await (dependencies.resourceRepository?.listGroups() || Promise.resolve([])),
    message: "节点组列表已加载"
  }));
  app.get("/api/v2/resources/roles", async () => ({
    success: true,
    data: await (dependencies.resourceRepository?.listRoles() || Promise.resolve([])),
    message: "角色列表已加载"
  }));
  app.post("/api/v2/resources/sync", async () => ({
    success: true,
    data: await (dependencies.resourceSyncService?.sync() || Promise.resolve({ nodes: 0, groups: 0, memberships: 0 })),
    message: "Confluent 资源同步完成"
  }));
  app.get("/api/v2/resources/node-status", async (request) => ({
    success: true,
    data: await (dependencies.resourceStatusService?.get(String((request.query as { refresh?: string }).refresh || "") === "1") || Promise.resolve([])),
    message: "节点运行状态已探测"
  }));

  app.put<{ Params: { id: string } }>("/api/v2/resources/nodes/:id", async (request) => {
    if (!dependencies.resourceConsistencyService) throw new AppError(503, "RESOURCE_CONSISTENCY_UNAVAILABLE", "节点一致性协调服务暂时不可用。");
    try {
      const value = await dependencies.resourceConsistencyService.updateNode(
        request.params.id,
        parse(nodeSchema, request.body, "请检查节点用途、节点组、IP、PXE MAC 和 BMC 地址。"),
        request.principal?.username || request.session?.user || "unknown"
      );
      if (!value) throw new AppError(404, "RESOURCE_NODE_NOT_FOUND", "节点不存在。");
      return { success: true, data: value, message: "节点规划已保存并同步到 Confluent" };
    } catch (error) { return resourceError(error); }
  });

  app.post<{ Params: { id: string } }>("/api/v2/resources/nodes/:id/bmc-credentials", async (request) => {
    if (!dependencies.bmcCredentialService) throw new AppError(503, "BMC_CREDENTIAL_SERVICE_UNAVAILABLE", "IPMI 凭据服务暂时不可用。");
    if (String(request.headers["x-forwarded-proto"] || "").toLowerCase() !== "https") throw new AppError(426, "HTTPS_REQUIRED", "IPMI 凭据只能通过 HTTPS 保存。");
    try {
      const value = await dependencies.bmcCredentialService.configure(request.params.id, parse(bmcCredentialSchema, request.body, "请完整填写 IPMI 用户、密码、协议和权限。"));
      if (!value) throw new AppError(404, "RESOURCE_NODE_NOT_FOUND", "节点不存在。");
      return { success: true, data: value, message: "IPMI 凭据已写入 Confluent 受保护属性" };
    } catch (error) {
      if ((error as { code?: string }).code === "BMC_ADDRESS_REQUIRED") throw new AppError(409, "BMC_ADDRESS_REQUIRED", "请先填写并保存 BMC/IPMI IP。");
      throw error;
    }
  });

  app.post<{ Params: { id: string } }>("/api/v2/resources/nodes/:id/root-credential", async (request) => {
    if (!dependencies.rootCredentialService) throw new AppError(503, "ROOT_CREDENTIAL_SERVICE_UNAVAILABLE", "root 凭据服务暂时不可用。");
    if (String(request.headers["x-forwarded-proto"] || "").toLowerCase() !== "https") throw new AppError(426, "HTTPS_REQUIRED", "root 密码只能通过 HTTPS 保存。");
    const input = parse(rootCredentialSchema, request.body, "root 密码至少 12 位，且两次输入必须一致。");
    const value = await dependencies.rootCredentialService.configure(request.params.id, input.password);
    if (!value) throw new AppError(404, "RESOURCE_NODE_NOT_FOUND", "节点不存在。");
    return { success: true, data: value, message: "root 密码已写入 Confluent 受保护属性" };
  });

  app.post("/api/v2/resources/groups", async (request, reply) => {
    if (!dependencies.resourceRepository?.createGroup) throw new AppError(503, "RESOURCE_STORE_UNAVAILABLE", "资源数据库暂时不可用。");
    try { const value = await dependencies.resourceRepository.createGroup(parse(groupSchema, request.body, "请检查节点组名称、用途和成员表达式。")); reply.code(201); return { success: true, data: value, message: "节点组已创建" }; }
    catch (error) { return resourceError(error); }
  });
  app.put<{ Params: { id: string } }>("/api/v2/resources/groups/:id", async (request) => {
    if (!dependencies.resourceRepository?.updateGroup) throw new AppError(503, "RESOURCE_STORE_UNAVAILABLE", "资源数据库暂时不可用。");
    try { const value = await dependencies.resourceRepository.updateGroup(request.params.id, parse(groupSchema, request.body, "请检查节点组名称、用途和成员表达式。")); if (!value) throw new AppError(404, "RESOURCE_GROUP_NOT_FOUND", "节点组不存在。"); return { success: true, data: value, message: "节点组已更新" }; }
    catch (error) { return resourceError(error); }
  });
  app.delete<{ Params: { id: string } }>("/api/v2/resources/groups/:id", async (request) => {
    if (!dependencies.resourceRepository?.deleteGroup) throw new AppError(503, "RESOURCE_STORE_UNAVAILABLE", "资源数据库暂时不可用。");
    try { if (!await dependencies.resourceRepository.deleteGroup(request.params.id)) throw new AppError(404, "RESOURCE_GROUP_NOT_FOUND", "节点组不存在。"); return { success: true, data: {}, message: "节点组已删除" }; }
    catch (error) { return resourceError(error); }
  });

  app.post("/api/v2/resources/roles", async (request, reply) => {
    if (!dependencies.resourceRepository?.createRole) throw new AppError(503, "RESOURCE_STORE_UNAVAILABLE", "资源数据库暂时不可用。");
    try { const value = await dependencies.resourceRepository.createRole(parse(roleSchema, request.body, "请检查角色名称、标识和用途。")); reply.code(201); return { success: true, data: value, message: "节点角色已创建" }; }
    catch (error) { return resourceError(error); }
  });
  app.put<{ Params: { id: string } }>("/api/v2/resources/roles/:id", async (request) => {
    if (!dependencies.resourceRepository?.updateRole) throw new AppError(503, "RESOURCE_STORE_UNAVAILABLE", "资源数据库暂时不可用。");
    try { const value = await dependencies.resourceRepository.updateRole(request.params.id, parse(roleSchema, request.body, "请检查角色名称、标识和用途。")); if (!value) throw new AppError(404, "RESOURCE_ROLE_NOT_FOUND", "节点角色不存在。"); return { success: true, data: value, message: "节点角色已更新" }; }
    catch (error) { return resourceError(error); }
  });
  app.delete<{ Params: { id: string } }>("/api/v2/resources/roles/:id", async (request) => {
    if (!dependencies.resourceRepository?.deleteRole) throw new AppError(503, "RESOURCE_STORE_UNAVAILABLE", "资源数据库暂时不可用。");
    try { if (!await dependencies.resourceRepository.deleteRole(request.params.id)) throw new AppError(404, "RESOURCE_ROLE_NOT_FOUND", "节点角色不存在。"); return { success: true, data: {}, message: "节点角色已删除" }; }
    catch (error) { return resourceError(error); }
  });
}

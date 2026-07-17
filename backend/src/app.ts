import Fastify from "fastify";
import type { AppConfig } from "./config.js";
import { registerAuthRoutes } from "./modules/auth/routes.js";
import { csrfMatches, parseCookies, verifySessionToken, type SessionPayload } from "./modules/auth/session.js";
import type { AuthPrincipal, AuthRepository } from "./modules/auth/repository.js";
import { requiredPermission } from "./modules/auth/permissions.js";
import { registerRbacRoutes } from "./modules/auth/rbac-routes.js";
import { registerResourceRoutes } from "./modules/resources/routes.js";
import { registerRepositoryRoutes } from "./modules/repositories/routes.js";
import { registerMigrationRoutes } from "./modules/migration/routes.js";
import { registerServiceConfigRoutes } from "./modules/service-configs/routes.js";
import { registerCatalogRoutes } from "./modules/catalog/routes.js";
import type { CatalogRepository } from "./modules/catalog/repository.js";
import type { TemplateMaterializeService } from "./modules/catalog/materialize.js";
import type { IsoImportService } from "./modules/catalog/iso-import.js";
import { registerOperationRoutes } from "./modules/operations/routes.js";
import type { OperationService } from "./modules/operations/service.js";
import { registerWorkbenchRoutes } from "./modules/workbench/routes.js";
import type { WorkbenchRepository } from "./modules/workbench/repository.js";
import type { WorkbenchService } from "./modules/workbench/service.js";
import type { ServiceManagementService } from "./modules/service-configs/routes.js";
import type { ServiceConfigDraftInput } from "./modules/service-configs/repository.js";
import type { SoftwareRepositoryInput } from "./modules/repositories/repository.js";
import type { SystemRepositoryDiscovery } from "./modules/repositories/system-discovery.js";
import type { NodeGroupInput, NodePlanningInput, NodeRoleInput } from "./modules/resources/repository.js";
import type { ResourceConsistencyService } from "./modules/resources/consistency-service.js";
import type { AuditInput } from "./modules/audit/repository.js";
import { AppError, errorPayload } from "./shared/errors.js";

declare module "fastify" {
  interface FastifyRequest {
    session: SessionPayload | null;
    principal: AuthPrincipal | null;
  }
}

type AppDependencies = {
  config: AppConfig;
  adminUser: string;
  passwordHash: string;
  authRepository?: AuthRepository;
  dashboardService?: { getDashboard: () => Promise<unknown> };
  serviceHealthService?: { get: () => Promise<unknown> };
  resourceRepository?: {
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
  resourceSyncService?: { sync: () => Promise<{ nodes: number; groups: number; memberships: number }> };
  resourceConsistencyService?: ResourceConsistencyService;
  resourceStatusService?: { get: (force?: boolean) => Promise<unknown[]> };
  bmcCredentialService?: { configure: (id: string, input: { method: "ipmi" | "redfish"; privilege: "user" | "operator" | "administrator"; username: string; password: string }) => Promise<unknown | null> };
  rootCredentialService?: { configure: (id: string, password: string) => Promise<unknown | null> };
  softwareRepositoryStore?: {
    list: () => Promise<unknown[]>;
    create: (input: SoftwareRepositoryInput) => Promise<unknown>;
    update: (id: string, input: SoftwareRepositoryInput) => Promise<unknown | null>;
    disable: (id: string) => Promise<boolean>;
    enable: (id: string) => Promise<boolean>;
  };
  systemRepositoryDiscovery?: SystemRepositoryDiscovery;
  auditStore?: { record: (input: AuditInput) => Promise<void> };
  migrationPreviewService?: { preview: () => Promise<unknown> };
  serviceConfigStore?: {
    list: () => Promise<unknown[]>;
    createValidatedDraft: (key: string, input: ServiceConfigDraftInput) => Promise<unknown | null>;
    getVersion?: (key: string, version: number) => Promise<unknown | null>;
    markApplied?: (key: string, version: number, validation: Record<string, unknown>) => Promise<unknown | null>;
    markFailed?: (key: string, version: number, validation: Record<string, unknown>) => Promise<unknown | null>;
  };
  pxeRootCredentialService?: {
    status: () => Promise<{ group: string; configured: boolean }>;
    configure: (password: string) => Promise<{ group: string; configured: boolean }>;
  };
  serviceManagementService?: ServiceManagementService;
  catalogRepository?: CatalogRepository;
  templateMaterializeService?: TemplateMaterializeService;
  isoImportService?: IsoImportService;
  operationService?: OperationService;
  scriptScanPaths?: string[];
  confluentOverview?: { get: () => Promise<unknown> };
  workbenchRepository?: WorkbenchRepository;
  workbenchService?: WorkbenchService;
  legacyImportService?: { import: (actor: string) => Promise<unknown> };
};

const anonymousPaths = new Set(["/api/v2/health", "/api/v2/auth/login", "/api/v2/auth/session"]);

export function buildApp(dependencies: AppDependencies) {
  const app = Fastify({ logger: false, bodyLimit: 2 * 1024 * 1024 });
  app.decorateRequest("session", null);
  app.decorateRequest("principal", null);

  app.addHook("onRequest", async (request) => {
    const token = parseCookies(request.headers.cookie).confluent_ui_session || "";
    request.session = verifySessionToken(token, dependencies.config.sessionSecret);
    const path=request.url.split("?",1)[0];
    if (!request.url.startsWith("/api/v2/")) return;
    if (path === "/api/v2/health" || path === "/api/v2/auth/login") return;
    if (path === "/api/v2/auth/session" && !request.session) return;
    if (!request.session) throw new AppError(401, "AUTH_REQUIRED", "请先登录。");
    request.principal = dependencies.authRepository
      ? await dependencies.authRepository.resolveByUsername(request.session.user)
      : { userId:request.session.userId || "",username:request.session.user,displayName:request.session.user,roles:request.session.roles || ["platform-admin"],roleNames:[request.session.role],permissions:["*"] };
    if (!request.principal) throw new AppError(401,"SESSION_REVOKED","账号已停用或登录状态已失效，请重新登录。");
    const permission=requiredPermission(request.method,path);
    if (!permission && !path.startsWith("/api/v2/auth/") && !anonymousPaths.has(path)) {
      throw new AppError(403,"PERMISSION_POLICY_MISSING","该接口尚未配置权限策略，已按安全默认拒绝访问。",{ path });
    }
    if (permission && !request.principal.permissions.includes("*") && !request.principal.permissions.includes(permission)) {
      throw new AppError(403,"PERMISSION_DENIED",`当前账号缺少权限：${permission}`,{ permission });
    }
    if (!["GET", "HEAD", "OPTIONS"].includes(request.method) && !csrfMatches(request.session, request.headers["x-csrf-token"])) {
      throw new AppError(403, "CSRF_INVALID", "安全校验失败，请刷新页面后重试。");
    }
  });

  app.addHook("onResponse", async (request, reply) => {
    if (!dependencies.auditStore || !request.url.startsWith("/api/v2/") || ["GET", "HEAD", "OPTIONS"].includes(request.method)) return;
    const path = request.url.split("?", 1)[0];
    const segments = path.split("/").filter(Boolean);
    const status = reply.statusCode;
    const outcome = status === 401 || status === 403 ? "denied" : status >= 400 ? "failure" : "success";
    try {
      await dependencies.auditStore.record({
        requestId: request.id,
        actor: request.session?.user || "anonymous",
        action: `${request.method.toLowerCase()}:${path}`,
        resourceType: segments[2] || "unknown",
        resourceId: segments.slice(3).join("/").slice(0, 256),
        outcome,
        details: { method: request.method, path, statusCode: status },
        ipAddress: request.ip || ""
      });
    } catch {
      // 审计落库失败不改写已经生成的业务响应，服务端监控负责告警。
    }
  });

  app.setErrorHandler((error, request, reply) => {
    const payload = errorPayload(error);
    if (payload.statusCode >= 500) {
      const failure = error instanceof Error ? error : new Error(String(error));
      console.error(JSON.stringify({
        event: "request.failed",
        requestId: request.id,
        method: request.method,
        path: request.url.split("?", 1)[0],
        statusCode: payload.statusCode,
        error: {
          name: failure.name,
          code: String((error as { code?: unknown }).code || "INTERNAL_ERROR"),
          message: failure.message
        }
      }));
    }
    reply.code(payload.statusCode).send(payload.body);
  });

  app.get("/api/v2/health", async () => ({
    success: true,
    data: { status: "ok", version: "v2" },
    message: "服务正常"
  }));

  registerAuthRoutes(app, dependencies);
  registerRbacRoutes(app,dependencies.authRepository);
  registerResourceRoutes(app, dependencies);
  registerRepositoryRoutes(app, dependencies.softwareRepositoryStore, dependencies.systemRepositoryDiscovery);
  registerMigrationRoutes(app, dependencies.migrationPreviewService,dependencies.legacyImportService);
  registerServiceConfigRoutes(app, dependencies.serviceConfigStore, dependencies.pxeRootCredentialService, dependencies.serviceManagementService);
  registerCatalogRoutes(app,dependencies.catalogRepository,{ scanPaths:dependencies.scriptScanPaths,materialize:dependencies.templateMaterializeService,isoImport:dependencies.isoImportService });
  registerOperationRoutes(app,dependencies.operationService);
  registerWorkbenchRoutes(app,dependencies.workbenchRepository,dependencies.workbenchService,dependencies.resourceRepository as never);

  app.get("/api/v2/confluent/overview",async () => {
    if (!dependencies.confluentOverview) return { success:true,backend:"confluent-cli",version:"",nodes:[],groups:[],profiles:[],discovery:{ count:0,rows:[] },hardware:{ available:false,timedOut:false,message:"未配置" },warnings:[] };
    return dependencies.confluentOverview.get();
  });

  app.get("/api/v2/dashboard", async () => ({
    success: true,
    data: await (dependencies.dashboardService?.getDashboard() || Promise.resolve({})),
    message: "总览数据已加载"
  }));
  app.get("/api/v2/services/health", async () => ({
    success: true,
    data: await (dependencies.serviceHealthService?.get() || Promise.resolve([])),
    message: "服务健康状态已更新"
  }));
  return app;
}

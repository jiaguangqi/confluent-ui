import { buildApp } from "./app.js";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ConfluentAdapter } from "./adapters/confluent.js";
import { getSystemDiskUsage } from "./adapters/disk.js";
import { collectServiceHealth } from "./adapters/system-probe.js";
import { loadConfig, redactDatabaseUrl } from "./config.js";
import { readMigrationFiles, runMigrations } from "./db/migrate.js";
import { createPool, verifyDatabase } from "./db/pool.js";
import { createDashboardRepository } from "./modules/dashboard/repository.js";
import { createDashboardService } from "./modules/dashboard/service.js";
import { createResourceRepository } from "./modules/resources/repository.js";
import { createResourceSyncService } from "./modules/resources/sync-service.js";
import { createResourceConsistencyService } from "./modules/resources/consistency-service.js";
import { createBmcCredentialService, createResourceStatusService, createRootCredentialService } from "./modules/resources/status-service.js";
import { createSoftwareRepositoryStore } from "./modules/repositories/repository.js";
import { createSystemRepositoryDiscovery } from "./modules/repositories/system-discovery.js";
import { createAuditRepository } from "./modules/audit/repository.js";
import { createLegacyMigrationPreviewService } from "./modules/migration/legacy-preview.js";
import { createLegacyImportService } from "./modules/migration/legacy-import.js";
import { createServiceConfigStore } from "./modules/service-configs/repository.js";
import { createServiceManagementService } from "./modules/service-configs/management.js";
import { createPrivilegedAgentClient } from "./adapters/privileged-agent.js";
import { createCatalogRepository } from "./modules/catalog/repository.js";
import { createTemplateMaterializeService } from "./modules/catalog/materialize.js";
import { createProfileReadinessService } from "./modules/catalog/profile-readiness.js";
import { createIsoImportService } from "./modules/catalog/iso-import.js";
import { createOperationRepository } from "./modules/operations/repository.js";
import { createOperationService } from "./modules/operations/service.js";
import { createWorkbenchRepository } from "./modules/workbench/repository.js";
import { createWorkbenchService } from "./modules/workbench/service.js";
import { createAuthRepository } from "./modules/auth/repository.js";

const config = loadConfig({
  ...process.env,
  SESSION_SECRET: process.env.SESSION_SECRET || process.env.CONFLUENT_UI_SESSION_SECRET,
  CONFLUENT_USER: process.env.CONFLUENT_USER || process.env.CONFLUENT_HTTP_USER,
  CONFLUENT_PASSPHRASE: process.env.CONFLUENT_PASSPHRASE || process.env.CONFLUENT_HTTP_PASSWORD
});
const adminUser = process.env.ADMIN_USER || process.env.CONFLUENT_UI_ADMIN_USER || "admin";
const passwordHash = process.env.ADMIN_PASSWORD_HASH || process.env.CONFLUENT_UI_PASSWORD_HASH || "";
if (!passwordHash) throw new Error("服务配置无效：ADMIN_PASSWORD_HASH");

const pool = createPool(config.databaseUrl);
const migrationDirectory = pathToFileURL(`${path.resolve(process.cwd(), "backend/migrations")}${path.sep}`);
const migrations = await readMigrationFiles(migrationDirectory);
const migrationResult = await runMigrations(pool, migrations);
const database = await verifyDatabase(pool);
const authRepository=createAuthRepository(pool);
await authRepository.bootstrapAdmin(adminUser,passwordHash);
const confluent = new ConfluentAdapter(config.confluentBinDir, {
  user: config.confluentUser,
  passphrase: config.confluentPassphrase
});
const repository = createDashboardRepository(pool);
const resourceRepository = createResourceRepository(pool);
const resourceSyncService = createResourceSyncService({ confluent, repository: resourceRepository });
const resourceConsistencyService=createResourceConsistencyService({ repository:resourceRepository,confluent });
const resourceStatusService = createResourceStatusService({ confluent, repository: resourceRepository });
const bmcCredentialService = createBmcCredentialService({ confluent, repository: resourceRepository });
const rootCredentialService = createRootCredentialService({ confluent, repository: resourceRepository });
const softwareRepositoryStore = createSoftwareRepositoryStore(pool);
const systemRepositoryDiscovery = createSystemRepositoryDiscovery({ profileRoot:config.confluentOsProfileDirectory,publicBaseUrl:config.confluentPublicOsUrl });
const auditStore = createAuditRepository(pool);
const migrationPreviewService = createLegacyMigrationPreviewService({ databasePath: config.legacyDatabasePath, pool });
const legacyImportService = createLegacyImportService({ databasePath:config.legacyDatabasePath,pool });
const serviceConfigStore = createServiceConfigStore(pool);
const privilegedAgent = createPrivilegedAgentClient(config.privilegedAgentSocket);
const catalogRepository = createCatalogRepository(pool);
const builtinBaselineSeed = await catalogRepository.seedBuiltinBaselines();
console.info(JSON.stringify({ event:"catalog.baselines.seed",...builtinBaselineSeed }));
const profileReadinessService = createProfileReadinessService({ profileRoot:config.confluentOsProfileDirectory });
const templateMaterializeService = createTemplateMaterializeService({ repository:catalogRepository,agent:privilegedAgent,manifestDirectory:config.materializeManifestDirectory });
const isoImportService = createIsoImportService({
  repository:catalogRepository,
  agent:privilegedAgent,
  libraryPath:config.isoLibraryPath,
  scanPaths:config.isoScanPaths,
  browserRoots:config.isoBrowserRoots,
  manifestDirectory:config.isoImportManifestDirectory
});
const operationRepository = createOperationRepository(pool);
const operationService = createOperationService({
  confluent,
  repository:operationRepository,
  ensureProfileCurrent:(profileName) => templateMaterializeService.ensureProfileCurrent(profileName),
  bmcReady:async (names) => {
    const nodes = await resourceRepository.listNodes();
    const ready = new Map(nodes.map((node) => [node.name,node.bmcReady]));
    return names.filter((name) => !ready.get(name));
  }
});
const workbenchRepository = createWorkbenchRepository(pool);
const workbenchService = createWorkbenchService({ resources:resourceRepository,confluent });
const serviceManagementService = createServiceManagementService({ agent: privilegedAgent, store: serviceConfigStore, manifestDirectory: config.serviceConfigManifestDirectory });
const pxeRootCredentialService = {
  status: () => confluent.getGlobalRootPasswordStatus("everything"),
  configure: (password: string) => confluent.configureGlobalRootPassword({ group: "everything", password })
};
const serviceHealthService = { get: () => collectServiceHealth(pool) };
let resourceSyncResult: { nodes: number; groups: number; memberships: number } | null = null;
try {
  resourceSyncResult = await resourceSyncService.sync();
} catch (error) {
  console.error(JSON.stringify({
    event: "resources.sync.failed",
    message: error instanceof Error ? error.message : "Confluent 资源同步失败"
  }));
}
const dashboardService = createDashboardService({
  confluent,
  repository,
  syncNodeStatus: () => resourceStatusService.get(false),
  getServices: serviceHealthService.get,
  getDisk: getSystemDiskUsage
});
const confluentOverview = {
  async get() {
    const [nodes,groups,profiles,templates] = await Promise.all([resourceRepository.listNodes(),resourceRepository.listGroups(),confluent.listDeploymentProfiles(),catalogRepository.listTemplates()]);
    const profileDiagnostics = (await profileReadinessService.inspect(profiles.profiles)).map((diagnostic) => {
      const profileTemplates = templates.filter((item) => item.profileName === diagnostic.profile);
      const publishedTemplates = profileTemplates.filter((item) => item.status === "published" && item.materializationStatus === "ready");
      const template = publishedTemplates[0] || profileTemplates[0];
      const templateState = !profileTemplates.length ? "missing" : publishedTemplates.length ? "published" : "draft";
      const templateWarning = !profileTemplates.length
        ? { code:"WORKBENCH_TEMPLATE_MISSING",message:"未定义工作台安装模板，PXE 将使用 Profile 自带安装配置。",detail:diagnostic.profile }
        : !publishedTemplates.length
          ? { code:"WORKBENCH_TEMPLATE_DRAFT",message:`已定义 ${profileTemplates.length} 个安装模板，但尚未发布独立部署 Profile。`,detail:profileTemplates.map((item) => item.name).join("、") }
          : null;
      return {
        ...diagnostic,
        template:template ? { id:template.id,name:template.name,status:template.status,version:template.version } : null,
        templates:profileTemplates.map((item) => ({ id:item.id,name:item.name,status:item.status,version:item.version,installerType:item.installerType,deploymentProfileName:item.deploymentProfileName,materializationStatus:item.materializationStatus })),
        templateCount:profileTemplates.length,templateState,
        warnings:templateWarning ? [...diagnostic.warnings,templateWarning] : diagnostic.warnings
      };
    });
    return {
      success:true,backend:"confluent-cli",version:"3.15.4",
      nodes:nodes.map((node) => ({ name:node.name,status:node.lifecycleState,ip:node.plannedIp,role:node.role?.name || "",model:"",location:"",bmc:node.bmcAddress,profile:node.osProfile,groups:node.groups.join(","),backendNote:node.syncStatus })),
      groups:groups.map((group) => ({ name:group.name,nodes:group.members })),profiles:profiles.profiles,profileDiagnostics,
      discovery:{ count:0,rows:[] },hardware:{ available:true,timedOut:false,message:"Confluent 资源已同步" },warnings:profileDiagnostics.filter((item) => !item.ready).map((item) => `${item.profile} 当前不可安全部署`)
    };
  }
};
const app = buildApp({ config, adminUser, passwordHash, authRepository, dashboardService, serviceHealthService, resourceRepository, resourceConsistencyService, resourceSyncService, resourceStatusService, bmcCredentialService, rootCredentialService, softwareRepositoryStore, systemRepositoryDiscovery, auditStore, migrationPreviewService, legacyImportService, serviceConfigStore, pxeRootCredentialService, serviceManagementService, catalogRepository, templateMaterializeService, isoImportService, operationService, scriptScanPaths:config.scriptScanPaths, confluentOverview, workbenchRepository, workbenchService });

const shutdown = async () => {
  await app.close();
  await pool.end();
};
process.once("SIGTERM", () => { void shutdown(); });
process.once("SIGINT", () => { void shutdown(); });

await app.listen({ host: config.host, port: config.port });
console.log(JSON.stringify({
  event: "server.started",
  address: `${config.host}:${config.port}`,
  database: { ...database, url: redactDatabaseUrl(config.databaseUrl) },
  migrations: migrationResult,
  resources: resourceSyncResult
}));

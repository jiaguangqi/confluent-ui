import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "../src/app.js";
import { hashPassword } from "../src/modules/auth/password.js";
import type { AppConfig } from "../src/config.js";

const config: AppConfig = {
  nodeEnv: "test",
  databaseUrl: "postgresql://confluent_ui:secret@127.0.0.1:5432/confluent_ui",
  sessionSecret: "test-session-secret-with-at-least-32-characters",
  host: "127.0.0.1",
  port: 4273,
  confluentBinDir: "/opt/confluent/bin",
  confluentUser: "",
  confluentPassphrase: "",
  privilegedAgentSocket: "/run/confluent-ui-admin.sock",
  serviceConfigManifestDirectory: "/var/lib/confluent-ui/service-configs",
  materializeManifestDirectory: "/var/lib/confluent-ui/materialize",
  isoImportManifestDirectory: "/var/lib/confluent-ui/iso-imports",
  isoLibraryPath: "/var/lib/confluent-ui/iso",
  isoScanPaths: ["/var/lib/confluent-ui/iso"],
  isoBrowserRoots: ["/"],
  scriptScanPaths: ["/opt/confluent-script-library","/install/postscripts"],
  confluentOsProfileDirectory: "/var/lib/confluent/public/os",
  confluentPublicOsUrl: "https://127.0.0.1/confluent-public/os",
  legacyDatabasePath: "/var/lib/confluent-ui/platform.db"
};

function cookieFrom(headers: Record<string, string | string[] | undefined>) {
  const value = headers["set-cookie"];
  return String(Array.isArray(value) ? value[0] : value || "").split(";", 1)[0];
}

test("健康检查无需登录且不暴露内部配置", async () => {
  const app = buildApp({ config, adminUser: "admin", passwordHash: hashPassword("correct-password", "test-salt") });
  const response = await app.inject({ method: "GET", url: "/api/v2/health" });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { success: true, data: { status: "ok", version: "v2" }, message: "服务正常" });
  assert.doesNotMatch(response.body, /secret|DATABASE_URL/i);
  await app.close();
});

test("受保护接口在未登录时返回统一 401", async () => {
  const app = buildApp({ config, adminUser: "admin", passwordHash: hashPassword("correct-password", "test-salt") });
  const response = await app.inject({ method: "GET", url: "/api/v2/dashboard" });
  assert.equal(response.statusCode, 401);
  assert.equal(response.json().code, "AUTH_REQUIRED");
  assert.equal(response.json().message, "请先登录。" );
  await app.close();
});

test("后端 RBAC 在每次请求时重新解析账号权限并阻止只读用户写操作", async () => {
  const principal={ userId:"user-1",username:"auditor",displayName:"审计员",roles:["auditor"],roleNames:["只读审计员"],permissions:["dashboard.read"] };
  const app=buildApp({
    config,adminUser:"admin",passwordHash:hashPassword("correct-password","test-salt"),
    authRepository:{ authenticate:async () => principal,resolveByUsername:async () => principal } as never,
    dashboardService:{ getDashboard:async () => ({ metrics:{ nodes:1 } }) },
    resourceSyncService:{ sync:async () => ({ nodes:0,groups:0,memberships:0 }) }
  });
  const login=await app.inject({ method:"POST",url:"/api/v2/auth/login",payload:{ account:"auditor",password:"long-enough-password" } });
  assert.equal(login.statusCode,200);
  assert.deepEqual(login.json().data.permissions,["dashboard.read"]);
  const headers={ cookie:cookieFrom(login.headers),"x-csrf-token":login.json().data.csrfToken };
  assert.equal((await app.inject({ method:"GET",url:"/api/v2/dashboard",headers })).statusCode,200);
  const denied=await app.inject({ method:"POST",url:"/api/v2/resources/sync",headers });
  assert.equal(denied.statusCode,403);
  assert.equal(denied.json().code,"PERMISSION_DENIED");
  assert.equal(denied.json().details.permission,"resources.write");
  await app.close();
});

test("账号被停用后已有会话立即失效", async () => {
  const principal={ userId:"user-1",username:"operator",displayName:"运维员",roles:["cluster-operator"],roleNames:["集群运维员"],permissions:["dashboard.read"] };
  let active=true;
  const app=buildApp({
    config,adminUser:"admin",passwordHash:hashPassword("correct-password","test-salt"),
    authRepository:{ authenticate:async () => principal,resolveByUsername:async () => active ? principal : null } as never
  });
  const login=await app.inject({ method:"POST",url:"/api/v2/auth/login",payload:{ account:"operator",password:"long-enough-password" } });
  active=false;
  const response=await app.inject({ method:"GET",url:"/api/v2/auth/session",headers:{ cookie:cookieFrom(login.headers) } });
  assert.equal(response.statusCode,401);
  assert.equal(response.json().code,"SESSION_REVOKED");
  await app.close();
});

test("没有配置权限策略的新接口按安全默认拒绝", async () => {
  const app=buildApp({ config,adminUser:"admin",passwordHash:hashPassword("correct-password","test-salt") });
  const login=await app.inject({ method:"POST",url:"/api/v2/auth/login",payload:{ account:"admin",password:"correct-password" } });
  const response=await app.inject({ method:"GET",url:"/api/v2/unmapped",headers:{ cookie:cookieFrom(login.headers) } });
  assert.equal(response.statusCode,403);
  assert.equal(response.json().code,"PERMISSION_POLICY_MISSING");
  await app.close();
});

test("RBAC 不允许停用最后一个平台管理员", async () => {
  const principal={ userId:"admin-1",username:"admin",displayName:"管理员",roles:["platform-admin"],roleNames:["平台管理员"],permissions:["*"] };
  const app=buildApp({
    config,adminUser:"admin",passwordHash:hashPassword("correct-password","test-salt"),
    authRepository:{
      authenticate:async () => principal,resolveByUsername:async () => principal,listUsers:async () => [],listRoles:async () => [],
      updateUser:async () => { throw Object.assign(new Error("last admin"),{ code:"RBAC_LAST_ADMIN" }); }
    } as never
  });
  const login=await app.inject({ method:"POST",url:"/api/v2/auth/login",payload:{ account:"admin",password:"correct-password" } });
  const response=await app.inject({
    method:"PUT",url:"/api/v2/rbac/users/admin-1",
    headers:{ cookie:cookieFrom(login.headers),"x-csrf-token":login.json().data.csrfToken },
    payload:{ username:"admin",displayName:"管理员",status:"disabled",roles:[] }
  });
  assert.equal(response.statusCode,409);
  assert.equal(response.json().code,"RBAC_LAST_ADMIN");
  await app.close();
});

test("登录后返回 HttpOnly 会话和 CSRF，错误凭据不返回堆栈", async () => {
  const app = buildApp({ config, adminUser: "admin", passwordHash: hashPassword("correct-password", "test-salt") });
  const failed = await app.inject({ method: "POST", url: "/api/v2/auth/login", payload: { account: "admin", password: "wrong" } });
  assert.equal(failed.statusCode, 401);
  assert.equal(failed.json().code, "INVALID_CREDENTIALS");
  assert.equal(failed.json().stack, undefined);

  const success = await app.inject({ method: "POST", url: "/api/v2/auth/login", payload: { account: "admin", password: "correct-password" } });
  assert.equal(success.statusCode, 200);
  assert.equal(success.json().data.user, "admin");
  assert.ok(success.json().data.csrfToken);
  assert.match(String(success.headers["set-cookie"]), /HttpOnly/);
  assert.match(String(success.headers["set-cookie"]), /SameSite=Strict/);
  await app.close();
});

test("写请求必须携带会话中的 CSRF", async () => {
  const app = buildApp({ config, adminUser: "admin", passwordHash: hashPassword("correct-password", "test-salt") });
  const login = await app.inject({ method: "POST", url: "/api/v2/auth/login", payload: { account: "admin", password: "correct-password" } });
  const cookie = cookieFrom(login.headers);
  const denied = await app.inject({ method: "POST", url: "/api/v2/auth/logout", headers: { cookie } });
  assert.equal(denied.statusCode, 403);
  assert.equal(denied.json().code, "CSRF_INVALID");

  const allowed = await app.inject({
    method: "POST",
    url: "/api/v2/auth/logout",
    headers: { cookie, "x-csrf-token": login.json().data.csrfToken }
  });
  assert.equal(allowed.statusCode, 200);
  await app.close();
});

test("登录后总览接口返回注入的真实聚合服务", async () => {
  const dashboard = { metrics: { nodes: 7, nodeGroups: 4, nodeRoles: 6, osImages: 3 }, updatedAt: "2026-07-11T02:24:30.000Z" };
  const app = buildApp({
    config,
    adminUser: "admin",
    passwordHash: hashPassword("correct-password", "test-salt"),
    dashboardService: { getDashboard: async () => dashboard }
  });
  const login = await app.inject({ method: "POST", url: "/api/v2/auth/login", payload: { account: "admin", password: "correct-password" } });
  const response = await app.inject({ method: "GET", url: "/api/v2/dashboard", headers: { cookie: cookieFrom(login.headers) } });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json().data, dashboard);
  await app.close();
});

test("服务配置页使用独立健康探测接口且不会触发完整总览", async () => {
  let dashboardCalls = 0;
  let healthCalls = 0;
  const services = [{ key: "confluent", name: "Confluent", status: "healthy" }];
  const app = buildApp({
    config,
    adminUser: "admin",
    passwordHash: hashPassword("correct-password", "test-salt"),
    dashboardService: { getDashboard: async () => { dashboardCalls += 1; return {}; } },
    serviceHealthService: { get: async () => { healthCalls += 1; return services; } }
  });
  const login = await app.inject({ method: "POST", url: "/api/v2/auth/login", payload: { account: "admin", password: "correct-password" } });
  const response = await app.inject({ method: "GET", url: "/api/v2/services/health", headers: { cookie: cookieFrom(login.headers) } });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json().data, services);
  assert.equal(healthCalls, 1);
  assert.equal(dashboardCalls, 0);
  await app.close();
});

test("系统镜像管理接口支持编辑工作台元数据", async () => {
  let received: unknown = null;
  const app = buildApp({
    config,
    adminUser: "admin",
    passwordHash: hashPassword("correct-password", "test-salt"),
    catalogRepository: {
      updateImage: async (id: string, input: unknown) => { received = { id,input }; return { id,...input as object }; }
    } as never
  });
  const login = await app.inject({ method: "POST", url: "/api/v2/auth/login", payload: { account: "admin", password: "correct-password" } });
  const response = await app.inject({
    method: "PUT",
    url: "/api/v2/platform/images/img-1",
    headers: { cookie: cookieFrom(login.headers), "x-csrf-token": login.json().data.csrfToken },
    payload: { name:"RHEL 8.9 标准镜像",osFamily:"rhel",version:"8.9",arch:"x86_64",sourcePath:"/var/lib/confluent/public/os/rhel-8.9",profileName:"rhel-8.9",checksum:"sha256:abc" }
  });
  assert.equal(response.statusCode,200);
  assert.equal(response.json().message,"系统镜像信息已更新；Confluent Profile 文件未被修改。");
  assert.equal((received as { id: string }).id,"img-1");
  assert.equal(((received as { input: { profileName: string } }).input).profileName,"rhel-8.9");
  await app.close();
});

test("安装模板另存为接口创建独立草稿副本", async () => {
  let received: unknown = null;
  const app = buildApp({
    config,
    adminUser: "admin",
    passwordHash: hashPassword("correct-password", "test-salt"),
    catalogRepository: {
      cloneTemplate: async (id: string, name: string) => {
        received = { id,name };
        return { id:"tpl-copy",name,status:"draft",version:1,deploymentProfileName:"" };
      }
    } as never
  });
  const login = await app.inject({ method:"POST",url:"/api/v2/auth/login",payload:{ account:"admin",password:"correct-password" } });
  const response = await app.inject({
    method:"POST",
    url:"/api/v2/platform/templates/tpl-1/clone",
    headers:{ cookie:cookieFrom(login.headers),"x-csrf-token":login.json().data.csrfToken },
    payload:{ name:"GPU LVM 标准-副本" }
  });
  assert.equal(response.statusCode,201);
  assert.equal(response.json().message,"安装模板副本已创建为草稿。");
  assert.deepEqual(received,{ id:"tpl-1",name:"GPU LVM 标准-副本" });
  assert.equal(response.json().template.status,"draft");
  await app.close();
});

test("资源接口返回节点、节点组、角色并通过受保护写请求触发同步", async () => {
  let syncCount = 0;
  const app = buildApp({
    config,
    adminUser: "admin",
    passwordHash: hashPassword("correct-password", "test-salt"),
    resourceRepository: {
      listNodes: async () => [{ id: "node-1", name: "gpu01" }],
      listGroups: async () => [{ id: "group-1", name: "gpu" }],
      listRoles: async () => [{ id: "role-1", name: "GPU 计算节点" }]
    },
    resourceSyncService: {
      sync: async () => { syncCount += 1; return { nodes: 1, groups: 1, memberships: 1 }; }
    }
  });
  const login = await app.inject({ method: "POST", url: "/api/v2/auth/login", payload: { account: "admin", password: "correct-password" } });
  const headers = { cookie: cookieFrom(login.headers) };
  assert.equal((await app.inject({ method: "GET", url: "/api/v2/resources/nodes", headers })).json().data[0].name, "gpu01");
  assert.equal((await app.inject({ method: "GET", url: "/api/v2/resources/groups", headers })).json().data[0].name, "gpu");
  assert.equal((await app.inject({ method: "GET", url: "/api/v2/resources/roles", headers })).json().data[0].name, "GPU 计算节点");

  const denied = await app.inject({ method: "POST", url: "/api/v2/resources/sync", headers });
  assert.equal(denied.statusCode, 403);
  const synced = await app.inject({
    method: "POST",
    url: "/api/v2/resources/sync",
    headers: { ...headers, "x-csrf-token": login.json().data.csrfToken }
  });
  assert.equal(synced.statusCode, 200);
  assert.equal(synced.json().message, "Confluent 资源同步完成");
  assert.equal(syncCount, 1);
  await app.close();
});

test("资源写接口校验节点组格式并支持节点组和角色 CRUD", async () => {
  const calls: Array<{ action: string; value: unknown }> = [];
  const app = buildApp({
    config,
    adminUser: "admin",
    passwordHash: hashPassword("correct-password", "test-salt"),
    resourceRepository: {
      listNodes: async () => [], listGroups: async () => [], listRoles: async () => [],
      createGroup: async (input) => { calls.push({ action: "group.create", value: input }); return { id: "group-1", ...input }; },
      updateGroup: async (id, input) => { calls.push({ action: `group.update:${id}`, value: input }); return { id, ...input }; },
      deleteGroup: async (id) => { calls.push({ action: `group.delete:${id}`, value: null }); return true; },
      createRole: async (input) => { calls.push({ action: "role.create", value: input }); return { id: "role-1", ...input }; },
      updateRole: async (id, input) => { calls.push({ action: `role.update:${id}`, value: input }); return { id, ...input }; },
      deleteRole: async (id) => { calls.push({ action: `role.delete:${id}`, value: null }); return true; }
    },
    resourceConsistencyService: {
      updateNode: async (id, input) => { calls.push({ action: `node:${id}`, value: input }); return { id,syncStatus:"synced" }; }
    } as never
  });
  const login = await app.inject({ method: "POST", url: "/api/v2/auth/login", payload: { account: "admin", password: "correct-password" } });
  const headers = { cookie: cookieFrom(login.headers), "x-csrf-token": login.json().data.csrfToken };

  const invalid = await app.inject({ method: "POST", url: "/api/v2/resources/groups", headers, payload: { name: "GPU 组", description: "错误" } });
  assert.equal(invalid.statusCode, 400);
  assert.equal(invalid.json().code, "VALIDATION_ERROR");

  const group = await app.inject({ method: "POST", url: "/api/v2/resources/groups", headers, payload: { name: "gpu01", description: "GPU 刀箱", memberExpression: "gpu[001-016]" } });
  assert.equal(group.statusCode, 201);
  assert.equal(group.json().data.name, "gpu01");

  const role = await app.inject({ method: "POST", url: "/api/v2/resources/roles", headers, payload: { slug: "gpu-compute", name: "GPU 计算节点", description: "GPU 训练与推理" } });
  assert.equal(role.statusCode, 201);

  const node = await app.inject({ method: "PUT", url: "/api/v2/resources/nodes/node-1", headers, payload: {
    purpose: "GPU 计算", groups: ["gpu01", "gpu01"], plannedIp: "192.0.2.250", pxeMac: "02:00:00:00:01:01",
    bmcAddress: "198.51.100.250", osProfile: "rhel-9-x86_64-default", bootMode: "uefi"
  } });
  assert.equal(node.statusCode, 200);
  assert.deepEqual((calls.find((item) => item.action === "node:node-1")?.value as { groups: string[] }).groups, ["gpu01"]);
  await app.close();
});

test("资源写接口把数据库冲突转换为可理解的 409", async () => {
  const app = buildApp({
    config,
    adminUser: "admin",
    passwordHash: hashPassword("correct-password", "test-salt"),
    resourceRepository: {
      listNodes: async () => [], listGroups: async () => [], listRoles: async () => [],
      createGroup: async () => { throw Object.assign(new Error("node group conflicts with node name"), { code: "23505" }); }
    }
  });
  const login = await app.inject({ method: "POST", url: "/api/v2/auth/login", payload: { account: "admin", password: "correct-password" } });
  const response = await app.inject({ method: "POST", url: "/api/v2/resources/groups", headers: { cookie: cookieFrom(login.headers), "x-csrf-token": login.json().data.csrfToken }, payload: { name: "gpu01", description: "冲突" } });
  assert.equal(response.statusCode, 409);
  assert.equal(response.json().code, "RESOURCE_CONFLICT");
  assert.equal(response.json().message, "节点组名不能与现有节点主机名相同。");
  await app.close();
});

test("IPMI 凭据使用专用接口且响应和审计不回显密码", async () => {
  let received: unknown = null;
  const events: unknown[] = [];
  const app = buildApp({
    config,
    adminUser: "admin",
    passwordHash: hashPassword("correct-password", "test-salt"),
    bmcCredentialService: { configure: async (id, input) => { received = { id, ...input }; return { id, configured: true }; } },
    auditStore: { record: async (input) => { events.push(input); } }
  });
  const login = await app.inject({ method: "POST", url: "/api/v2/auth/login", payload: { account: "admin", password: "correct-password" } });
  const response = await app.inject({ method: "POST", url: "/api/v2/resources/nodes/node-1/bmc-credentials", headers: { cookie: cookieFrom(login.headers), "x-csrf-token": login.json().data.csrfToken, "x-forwarded-proto": "https" }, payload: { username: "ADMIN", password: "brand-password", method: "ipmi", privilege: "administrator" } });
  assert.equal(response.statusCode, 200);
  assert.equal((received as { password: string }).password, "brand-password");
  assert.doesNotMatch(response.body, /brand-password|ADMIN/);
  assert.doesNotMatch(JSON.stringify(events), /brand-password|ADMIN/);
  await app.close();
});

test("root 密码使用 HTTPS 专用接口且不回显", async () => {
  let received: unknown = null;
  const events: unknown[] = [];
  const app = buildApp({
    config,
    adminUser: "admin",
    passwordHash: hashPassword("correct-password", "test-salt"),
    rootCredentialService: { configure: async (id, password) => { received = { id, password }; return { id, configured: true }; } },
    auditStore: { record: async (input) => { events.push(input); } }
  });
  const login = await app.inject({ method: "POST", url: "/api/v2/auth/login", payload: { account: "admin", password: "correct-password" } });
  const response = await app.inject({ method: "POST", url: "/api/v2/resources/nodes/node-1/root-credential", headers: { cookie: cookieFrom(login.headers), "x-csrf-token": login.json().data.csrfToken, "x-forwarded-proto": "https" }, payload: { password: "root-secret-123", confirmPassword: "root-secret-123" } });
  assert.equal(response.statusCode, 200);
  assert.equal((received as { password: string }).password, "root-secret-123");
  assert.doesNotMatch(response.body, /root-secret-123/);
  assert.doesNotMatch(JSON.stringify(events), /root-secret-123/);
  await app.close();
});

test("软件源 API 校验路径并保存配置", async () => {
  let saved: unknown = null;
  const app = buildApp({
    config,
    adminUser: "admin",
    passwordHash: hashPassword("correct-password", "test-salt"),
    softwareRepositoryStore: {
      list: async () => [],
      create: async (input) => { saved = input; return { id: "repo-1", ...input, enabled: true, status: "draft" }; },
      update: async () => null,
      disable: async () => true,
      enable: async () => true
    },
    systemRepositoryDiscovery: { list: async () => [{ id: "confluent:profile:baseos", origin: "confluent", readOnly: true, profileName: "profile", variant: "BaseOS" }] as never[] }
  });
  const login = await app.inject({ method: "POST", url: "/api/v2/auth/login", payload: { account: "admin", password: "correct-password" } });
  const headers = { cookie: cookieFrom(login.headers), "x-csrf-token": login.json().data.csrfToken };
  const listed = await app.inject({ method: "GET", url: "/api/v2/repositories", headers });
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.json().data[0].origin, "confluent");
  assert.equal(listed.json().data[0].readOnly, true);
  const invalid = await app.inject({ method: "POST", url: "/api/v2/repositories", headers, payload: { name: "bad", type: "yum", localPath: "relative" } });
  assert.equal(invalid.statusCode, 400);
  const created = await app.inject({ method: "POST", url: "/api/v2/repositories", headers, payload: { name: "rocky9", type: "yum", upstreamUrl: "https://mirror.example/rocky", localPath: "/srv/repos/rocky9", publishUrl: "http://repo.local/rocky9", syncSchedule: "0 2 * * *" } });
  assert.equal(created.statusCode, 201);
  assert.equal(created.json().data.name, "rocky9");
  assert.equal((saved as { localPath: string }).localPath, "/srv/repos/rocky9");
  await app.close();
});

test("写请求审计只记录路径和结果，不记录请求中的敏感字段", async () => {
  const events: unknown[] = [];
  const app = buildApp({
    config,
    adminUser: "admin",
    passwordHash: hashPassword("correct-password", "test-salt"),
    resourceRepository: {
      listNodes: async () => [], listGroups: async () => [], listRoles: async () => [],
      createRole: async (input) => ({ id: "role-1", ...input })
    },
    auditStore: { record: async (input) => { events.push(input); } }
  });
  const login = await app.inject({ method: "POST", url: "/api/v2/auth/login", payload: { account: "admin", password: "correct-password" } });
  const headers = { cookie: cookieFrom(login.headers), "x-csrf-token": login.json().data.csrfToken };
  const created = await app.inject({ method: "POST", url: "/api/v2/resources/roles", headers, payload: { slug: "gpu-test", name: "GPU 测试角色", description: "secret.password=do-not-log" } });
  assert.equal(created.statusCode, 201);
  const text = JSON.stringify(events);
  assert.match(text, /post:\/api\/v2\/resources\/roles/);
  assert.match(text, /"actor":"admin"/);
  assert.doesNotMatch(text, /do-not-log|correct-password/);
  await app.close();
});

test("旧版迁移盘点接口需要登录且只返回注入的只读报告", async () => {
  let previewCount = 0;
  const report = { source: { databaseName: "platform.db" }, ready: false, totals: { blockingIssues: 2 } };
  const app = buildApp({
    config,
    adminUser: "admin",
    passwordHash: hashPassword("correct-password", "test-salt"),
    migrationPreviewService: { preview: async () => { previewCount += 1; return report; } }
  });
  const denied = await app.inject({ method: "GET", url: "/api/v2/migrations/legacy-preview" });
  assert.equal(denied.statusCode, 401);
  const login = await app.inject({ method: "POST", url: "/api/v2/auth/login", payload: { account: "admin", password: "correct-password" } });
  const response = await app.inject({ method: "GET", url: "/api/v2/migrations/legacy-preview", headers: { cookie: cookieFrom(login.headers) } });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json().data, report);
  assert.equal(previewCount, 1);
  assert.doesNotMatch(response.body, /\/var\/lib\/confluent-ui/);
  await app.close();
});

test("服务配置草稿使用结构化校验且不直接应用系统", async () => {
  let saved: unknown = null;
  const app = buildApp({
    config,
    adminUser: "admin",
    passwordHash: hashPassword("correct-password", "test-salt"),
    serviceConfigStore: {
      list: async () => [],
      createValidatedDraft: async (key, input) => { saved = { key, input }; return { key, version: 1, status: "validated" }; }
    }
  });
  const login = await app.inject({ method: "POST", url: "/api/v2/auth/login", payload: { account: "admin", password: "correct-password" } });
  const headers = { cookie: cookieFrom(login.headers), "x-csrf-token": login.json().data.csrfToken };
  const invalid = await app.inject({ method: "POST", url: "/api/v2/service-configs/ntp/drafts", headers, payload: { config: { servers: [] }, changeSummary: "短" } });
  assert.equal(invalid.statusCode, 400);
  const created = await app.inject({ method: "POST", url: "/api/v2/service-configs/ntp/drafts", headers, payload: { config: { servers: ["ntp.aliyun.com"], allowNetworks: ["192.0.2.0/24"] }, changeSummary: "更新集群上游时间服务器" } });
  assert.equal(created.statusCode, 201);
  assert.equal(created.json().data.status, "validated");
  assert.match(created.json().message, /尚未应用到系统/);
  assert.equal((saved as { input: { createdBy: string } }).input.createdBy, "admin");
  await app.close();
});

test("服务管理接口执行配置检查和受控生命周期操作", async () => {
  const calls: Array<{ action: string; key: string; operation?: string }> = [];
  const app = buildApp({
    config,
    adminUser: "admin",
    passwordHash: hashPassword("correct-password", "test-salt"),
    serviceManagementService: {
      check: async (key) => {
        calls.push({ action: "check", key });
        return { key, unit: "chronyd.service", activeState: "active", enabledState: "enabled", checks: [{ key: "syntax", label: "配置语法", status: "passed", message: "配置语法正确" }] };
      },
      control: async (key, operation) => {
        calls.push({ action: "control", key, operation });
        return { key, operation, unit: "chronyd.service", activeState: operation === "stop" ? "inactive" : "active" };
      },
      remediate: async (key, remediation) => {
        calls.push({ action: "remediate", key, operation: remediation });
        return { key, remediation, activeState: "active", backup: "/backup/dns", disabledFiles: ["pxe.conf"] };
      },
      apply: async (key, version) => {
        calls.push({ action: "apply", key, operation: String(version) });
        return { key, version, status: "applied" };
      }
    }
  });
  const login = await app.inject({ method: "POST", url: "/api/v2/auth/login", payload: { account: "admin", password: "correct-password" } });
  const auth = { cookie: cookieFrom(login.headers), "x-csrf-token": login.json().data.csrfToken };

  const checked = await app.inject({ method: "POST", url: "/api/v2/service-configs/ntp/check", headers: auth });
  assert.equal(checked.statusCode, 200);
  assert.equal(checked.json().data.checks[0].status, "passed");

  const insecure = await app.inject({ method: "POST", url: "/api/v2/service-configs/ntp/actions", headers: auth, payload: { action: "restart", confirmText: "NTP" } });
  assert.equal(insecure.statusCode, 426);
  const restarted = await app.inject({ method: "POST", url: "/api/v2/service-configs/ntp/actions", headers: { ...auth, "x-forwarded-proto": "https" }, payload: { action: "restart", confirmText: "NTP" } });
  assert.equal(restarted.statusCode, 200);
  assert.equal(restarted.json().data.activeState, "active");

  const insecureRemediation = await app.inject({ method: "POST", url: "/api/v2/service-configs/dns/remediations/disable-dhcp-conflicts", headers: auth, payload: { confirmText: "DNS" } });
  assert.equal(insecureRemediation.statusCode, 426);
  const wrongRemediation = await app.inject({ method: "POST", url: "/api/v2/service-configs/dns/remediations/disable-dhcp-conflicts", headers: { ...auth, "x-forwarded-proto": "https" }, payload: { confirmText: "错误" } });
  assert.equal(wrongRemediation.statusCode, 400);
  const remediated = await app.inject({ method: "POST", url: "/api/v2/service-configs/dns/remediations/disable-dhcp-conflicts", headers: { ...auth, "x-forwarded-proto": "https" }, payload: { confirmText: "DNS" } });
  assert.equal(remediated.statusCode, 200);
  assert.deepEqual(remediated.json().data.disabledFiles, ["pxe.conf"]);
  assert.deepEqual(calls.slice(0, 3), [{ action: "check", key: "ntp" }, { action: "control", key: "ntp", operation: "restart" }, { action: "remediate", key: "dns", operation: "disable-dhcp-conflicts" }]);
  await app.close();
});

test("配置版本只有经过明确确认才能应用到系统", async () => {
  let applied = 0;
  const app = buildApp({
    config,
    adminUser: "admin",
    passwordHash: hashPassword("correct-password", "test-salt"),
    serviceManagementService: {
      check: async () => ({}),
      control: async () => ({}),
      remediate: async () => ({}),
      apply: async (key, version) => { applied += 1; return { key, version, status: "applied" }; }
    }
  });
  const login = await app.inject({ method: "POST", url: "/api/v2/auth/login", payload: { account: "admin", password: "correct-password" } });
  const headers = { cookie: cookieFrom(login.headers), "x-csrf-token": login.json().data.csrfToken, "x-forwarded-proto": "https" };
  const denied = await app.inject({ method: "POST", url: "/api/v2/service-configs/ntp/versions/2/apply", headers, payload: { confirmText: "错误" } });
  assert.equal(denied.statusCode, 400);
  assert.equal(applied, 0);
  const result = await app.inject({ method: "POST", url: "/api/v2/service-configs/ntp/versions/2/apply", headers, payload: { confirmText: "NTP" } });
  assert.equal(result.statusCode, 200);
  assert.equal(applied, 1);
  await app.close();
});

test("PXE root 密码作为 Confluent 全局服务凭据通过 HTTPS 设置", async () => {
  let configuredPassword = "";
  const app = buildApp({
    config,
    adminUser: "admin",
    passwordHash: hashPassword("correct-password", "test-salt"),
    pxeRootCredentialService: {
      status: async () => ({ group: "everything", configured: false }),
      configure: async (password) => { configuredPassword = password; return { group: "everything", configured: true }; }
    }
  });
  const login = await app.inject({ method: "POST", url: "/api/v2/auth/login", payload: { account: "admin", password: "correct-password" } });
  const headers = { cookie: cookieFrom(login.headers), "x-csrf-token": login.json().data.csrfToken };
  const status = await app.inject({ method: "GET", url: "/api/v2/service-configs/confluent/pxe-root-credential", headers });
  assert.equal(status.json().data.configured, false);
  const insecure = await app.inject({ method: "POST", url: "/api/v2/service-configs/confluent/pxe-root-credential", headers, payload: { password: "cluster-root-123", confirmPassword: "cluster-root-123" } });
  assert.equal(insecure.statusCode, 426);
  const saved = await app.inject({ method: "POST", url: "/api/v2/service-configs/confluent/pxe-root-credential", headers: { ...headers, "x-forwarded-proto": "https" }, payload: { password: "cluster-root-123", confirmPassword: "cluster-root-123" } });
  assert.equal(saved.statusCode, 200);
  assert.equal(saved.json().data.group, "everything");
  assert.equal(configuredPassword, "cluster-root-123");
  assert.doesNotMatch(saved.body, /cluster-root-123/);
  await app.close();
});

test("PXE DHCP 只允许启动或重启 Confluent 父服务，不允许从子服务入口停止", async () => {
  const calls: string[] = [];
  const app = buildApp({
    config,
    adminUser: "admin",
    passwordHash: hashPassword("correct-password", "test-salt"),
    serviceManagementService: {
      check: async () => ({}),
      control: async (_key, action) => { calls.push(action); return { action }; },
      remediate: async () => ({}),
      apply: async () => ({})
    }
  });
  const login = await app.inject({ method: "POST", url: "/api/v2/auth/login", payload: { account: "admin", password: "correct-password" } });
  const headers = { cookie: cookieFrom(login.headers), "x-csrf-token": login.json().data.csrfToken, "x-forwarded-proto": "https" };
  const stopped = await app.inject({ method: "POST", url: "/api/v2/service-configs/pxe-dhcp/actions", headers, payload: { action: "stop", confirmText: "PXE DHCP" } });
  assert.equal(stopped.statusCode, 400);
  assert.match(stopped.json().message, /不能单独停止/);
  assert.deepEqual(calls, []);
  const started = await app.inject({ method: "POST", url: "/api/v2/service-configs/pxe-dhcp/actions", headers, payload: { action: "start", confirmText: "PXE DHCP" } });
  assert.equal(started.statusCode, 200);
  assert.deepEqual(calls, ["start"]);
  await app.close();
});

test("PXE DHCP 新集群配置校验 Confluent 网卡策略字段", async () => {
  const drafts: Array<Record<string, unknown>> = [];
  const app = buildApp({
    config,
    adminUser: "admin",
    passwordHash: hashPassword("correct-password", "test-salt"),
    serviceConfigStore: {
      list: async () => [],
      createValidatedDraft: async (key, input) => { drafts.push(input.config); return { key, version: 1, status: "validated", config: input.config }; }
    }
  });
  const login = await app.inject({ method: "POST", url: "/api/v2/auth/login", payload: { account: "admin", password: "correct-password" } });
  const headers = { cookie: cookieFrom(login.headers), "x-csrf-token": login.json().data.csrfToken };
  const invalid = await app.inject({ method: "POST", url: "/api/v2/service-configs/pxe-dhcp/drafts", headers, payload: { config: { interfaces: [], dnsServers: [], defaultGateway: "", enableLegacyPxe: true, initializeTftp: true }, changeSummary: "初始化 PXE DHCP" } });
  assert.equal(invalid.statusCode, 400);
  const saved = await app.inject({ method: "POST", url: "/api/v2/service-configs/pxe-dhcp/drafts", headers, payload: { config: { interfaces: ["ens192"], dnsServers: ["192.0.2.10"], defaultGateway: "192.0.2.254", enableLegacyPxe: true, initializeTftp: true }, changeSummary: "初始化 PXE DHCP" } });
  assert.equal(saved.statusCode, 201);
  assert.deepEqual(drafts, [{ interfaces: ["ens192"], dnsServers: ["192.0.2.10"], defaultGateway: "192.0.2.254", enableLegacyPxe: true, initializeTftp: true }]);
  await app.close();
});

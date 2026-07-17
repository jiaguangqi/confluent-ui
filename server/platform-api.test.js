import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createPlatformDatabase } from "./database.js";
import { buildTemplateScriptManifest, createPlatformApi } from "./platform-api.js";

function harness(cli, overrides = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), "confluent-platform-api-"));
  const database = createPlatformDatabase(path.join(directory, "platform.db"));
  let body = {};
  let response = null;
  const api = createPlatformApi({
    database,
    cli,
    runAdminAction: async () => ({ ok: true, data: {} }),
    audit: async () => {},
    jsonResponse: (_res, status, payload) => { response = { status, payload }; },
    readJsonBody: async () => body,
    materializeDir: path.join(directory, "materialize"),
    scanPaths: [directory],
    getDeploymentStatus: async (target) => ({ success: true, target, rows: [{ node: "n001", state: "installing", profile: "rhel", detail: "installing", progress: null }] }),
    getPxePreflight: overrides.getPxePreflight || (async () => ({ readyProfiles: ["rhel"] })),
    getOverview: overrides.getOverview || (async () => ({ nodes: [] })),
    configureNodeIdentity: overrides.configureNodeIdentity || (async () => ({ ok: true })),
    renameNodeGroup: overrides.renameNodeGroup || (async () => ({ ok: true, updatedNodes: [] })),
    sanitize: (value) => String(value),
    nodeLogDir: path.join(directory, "logs")
  });
  return {
    directory,
    database,
    setBody(value) { body = value; },
    getResponse() { return response; },
    async request(method, pathname) {
      response = null;
      const req = { method, url: pathname, socket: { encrypted: true, remoteAddress: "127.0.0.1" }, headers: {} };
      await api.handle(req, {}, pathname.split("?")[0], { user: "admin", role: "admin" }, "test-request");
      return response;
    },
    close() { database.close(); rmSync(directory, { recursive: true, force: true }); }
  };
}

function publishedScript(database, input) {
  const script = database.createScript({ category: "postscript", language: "bash", stage: "post", ...input });
  const content = input.content || `echo ${script.slug}\n`;
  const version = database.createScriptVersion(script.id, {
    version: 1,
    content,
    checksum: createHash("sha256").update(content).digest("hex"),
    validation: { errors: [], warnings: [] }
  });
  return { script: database.publishScriptVersion(script.id, version.id), version };
}

test("模板物化会把模板、节点组和节点脚本解析成 xCAT 风格执行范围", () => {
  const context = harness(async () => ({ ok: true, stdout: "", stderr: "" }));
  try {
    context.database.createNodeGroup({ name: "bc01", purpose: "CPU 节点" });
    context.database.createNodeGroup({ name: "bc02", purpose: "GPU 节点" });
    const template = context.database.createTemplate({
      name: "RHEL 标准模板",
      profileName: "rhel-9-x86_64-default",
      timezone: "Asia/Shanghai",
      partitioning: "autopart --type=lvm",
      packages: ["@core"],
      services: [],
      syncFiles: []
    });
    const workflow = context.database.createWorkflow({ name: "首装", type: "new_cluster", templateId: template.id });
    context.database.createNodePlan({ workflowId: workflow.id, hostname: "cpu001", nodeGroups: ["bc01"], ipAddress: "192.0.2.26", pxeMac: "02:00:00:00:01:01" });
    context.database.createNodePlan({ workflowId: workflow.id, hostname: "gpu001", nodeGroups: ["bc02"], ipAddress: "192.0.2.27", pxeMac: "02:00:00:00:01:02" });
    const common = publishedScript(context.database, { slug: "common-init", name: "通用初始化" });
    const gpu = publishedScript(context.database, { slug: "gpu-driver", name: "GPU 驱动" });
    const cpu = publishedScript(context.database, { slug: "cpu-tune", name: "CPU 调优" });
    context.database.createAssignment({ scopeType: "template", scopeName: template.id, scriptId: common.script.id, versionId: common.version.id, sortOrder: 10 });
    context.database.createAssignment({ scopeType: "group", scopeName: "bc02", scriptId: gpu.script.id, versionId: gpu.version.id, sortOrder: 20 });
    context.database.createAssignment({ scopeType: "node", scopeName: "cpu001", scriptId: cpu.script.id, versionId: cpu.version.id, sortOrder: 30 });

    const manifest = buildTemplateScriptManifest(context.database, template);
    assert.deepEqual(manifest.targetNodes, ["cpu001", "gpu001"]);
    assert.equal(manifest.scripts.find((script) => script.slug === "common-init")?.targetMode, "all");
    assert.deepEqual(manifest.scripts.find((script) => script.slug === "gpu-driver")?.nodes, ["gpu001"]);
    assert.deepEqual(manifest.scripts.find((script) => script.slug === "cpu-tune")?.nodes, ["cpu001"]);
  } finally { context.close(); }
});

test("批量操作先预览真实目标，再以后台任务执行", async () => {
  const calls = [];
  const context = harness(async (command, args) => {
    calls.push([command, args]);
    if (command === "nodelist") return { ok: true, stdout: "n001\nn002\n", stderr: "" };
    await new Promise((resolve) => setTimeout(resolve, 10));
    return { ok: true, stdout: "done", stderr: "", command: `${command} ${args.join(" ")}` };
  });
  try {
    context.setBody({ action: "power_on", target: "n[001-002]" });
    const preview = await context.request("POST", "/api/platform/operations/preview");
    assert.equal(preview.status, 200);
    assert.equal(preview.payload.plan.nodeCount, 2);

    context.setBody({ action: "power_on", target: "n[001-002]", execute: true, confirmText: "n[001-002]" });
    const execute = await context.request("POST", "/api/platform/operations/execute");
    assert.equal(execute.status, 202);
    assert.equal(execute.payload.job.status, "running");
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(context.database.getJob(execute.payload.job.id).status, "completed");
    assert.deepEqual(calls.at(-1), ["nodepower", ["n[001-002]", "on"]]);
  } finally { context.close(); }
});

test("部署监控合并 nodedeploy 状态和集中日志尾部", async () => {
  const context = harness(async (command) => command === "nodelist" ? { ok: true, stdout: "n001\n", stderr: "" } : { ok: true, stdout: "", stderr: "" });
  try {
    const directory = path.join(context.directory, "logs", "n001");
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, "firstboot.log"), "step 1\nstep 2\ncompleted\n");
    const response = await context.request("GET", "/api/platform/deployment-monitor?target=n001");
    assert.equal(response.status, 200);
    assert.equal(response.payload.deployment.rows[0].state, "installing");
    assert.equal(response.payload.logs[0].available, true, JSON.stringify(response.payload.logs[0]));
    assert.match(response.payload.logs[0].files[0].tail, /completed/);
  } finally { context.close(); }
});

test("节点组 API 支持新增删除并阻止真实节点同名", async () => {
  const context = harness(async () => ({ ok: true, stdout: "", stderr: "" }), { getOverview: async () => ({ nodes: [{ name: "real01" }] }) });
  try {
    context.setBody({ name: "bc01", purpose: "一号刀箱", memberExpression: "bc01n[01-16]" });
    const created = await context.request("POST", "/api/platform/node-groups");
    assert.equal(created.status, 201);
    assert.equal(created.payload.group.name, "bc01");

    context.setBody({ name: "real01", purpose: "冲突组" });
    const conflict = await context.request("POST", "/api/platform/node-groups");
    assert.equal(conflict.status, 422);
    assert.match(conflict.payload.errors.join(" "), /真实 Confluent 节点/);

    const list = await context.request("GET", "/api/platform/node-groups");
    assert.ok(list.payload.groups.some((group) => group.name === "bc01"));
    const removed = await context.request("DELETE", `/api/platform/node-groups/${created.payload.group.id}`);
    assert.equal(removed.status, 200);
  } finally { context.close(); }
});

test("CSV 多节点组预检返回缺失组且不泄露密码", async () => {
  const configured = [];
  const context = harness(async () => ({ ok: true, stdout: "", stderr: "" }), { configureNodeIdentity: async (input) => { configured.push(input.hostname); return { ok: true }; } });
  try {
    const workflow = context.database.createWorkflow({ name: "批量导入", type: "new_cluster" });
    const csv = '主机名,用途,节点组,规划 IP,PXE MAC,BMC/IPMI IP,IPMI用户,IPMI密码,root密码,IPMI权限,启动模式\nnode001,计算,"cpu,hpc,bc01",192.0.2.76,02:00:00:00:03:01,198.51.100.55,admin,ipmi-secret-1,root-secret-123,administrator,uefi\n';
    context.setBody({ workflowId: workflow.id, csv });
    const preview = await context.request("POST", "/api/platform/node-plans/import");
    assert.equal(preview.status, 200);
    assert.deepEqual(preview.payload.missingGroups, ["bc01"]);
    assert.deepEqual(preview.payload.preview[0].nodeGroups, ["cpu", "hpc", "bc01"]);
    assert.equal(JSON.stringify(preview.payload).includes("ipmi-secret-1"), false);
    assert.equal(JSON.stringify(preview.payload).includes("root-secret-123"), false);

    context.setBody({ names: preview.payload.missingGroups });
    assert.equal((await context.request("POST", "/api/platform/node-groups/bulk")).status, 201);
    context.setBody({ workflowId: workflow.id, csv, execute: true, confirmText: "1" });
    const imported = await context.request("POST", "/api/platform/node-plans/import");
    assert.equal(imported.status, 201);
    assert.deepEqual(configured, ["node001"]);
    assert.equal(context.database.listNodePlans()[0].bmcCredentialConfigured, true);
  } finally { context.close(); }
});

test("CSV 导入只新增，数据库或 Confluent 已有节点时不会调用写入", async () => {
  let configured = 0;
  const context = harness(async () => ({ ok: true, stdout: "", stderr: "" }), {
    getOverview: async () => ({ nodes: [{ name: "actual01" }] }),
    configureNodeIdentity: async () => { configured += 1; return { ok: true }; }
  });
  try {
    const workflow = context.database.createWorkflow({ name: "禁止覆盖", type: "add_nodes" });
    context.database.createNodePlan({ workflowId: workflow.id, hostname: "planned01", nodeGroups: ["cpu"], ipAddress: "192.0.2.151", pxeMac: "02:00:00:00:06:01" });
    const credentials = ",198.51.100.110,admin,bmc-secret,root-secret-123,operator,uefi";

    context.setBody({ workflowId: workflow.id, csv: `主机名,用途,节点组,规划 IP,PXE MAC,BMC/IPMI IP,IPMI用户,IPMI密码,root密码,IPMI权限,启动模式\nplanned01,重复,cpu,192.0.2.152,02:00:00:00:06:02${credentials}\n`, execute: true, confirmText: "1" });
    const plannedConflict = await context.request("POST", "/api/platform/node-plans/import");
    assert.equal(plannedConflict.status, 409);
    assert.equal(plannedConflict.payload.code, "IMPORT_CREATE_ONLY_CONFLICT");
    assert.equal(configured, 0);

    context.setBody({ workflowId: workflow.id, csv: `主机名,用途,节点组,规划 IP,PXE MAC,BMC/IPMI IP,IPMI用户,IPMI密码,root密码,IPMI权限,启动模式\nactual01,真实节点,cpu,192.0.2.153,02:00:00:00:06:03${credentials}\n`, execute: true, confirmText: "1" });
    const actualConflict = await context.request("POST", "/api/platform/node-plans/import");
    assert.equal(actualConflict.status, 409);
    assert.equal(actualConflict.payload.code, "IMPORT_CREATE_ONLY_CONFLICT");
    assert.equal(configured, 0);
  } finally { context.close(); }
});

test("单节点新增遇到既有规划时不会调用 Confluent 写入", async () => {
  let configured = 0;
  const context = harness(async () => ({ ok: true, stdout: "", stderr: "" }), {
    configureNodeIdentity: async () => { configured += 1; return { ok: true }; }
  });
  try {
    const workflow = context.database.createWorkflow({ name: "单节点禁止覆盖", type: "add_nodes" });
    context.database.createNodePlan({ workflowId: workflow.id, hostname: "node101", nodeGroups: ["cpu"], ipAddress: "192.0.2.176", pxeMac: "02:00:00:00:07:01" });
    context.setBody({ workflowId: workflow.id, hostname: "node102", purpose: "重复 IP", nodeGroups: ["cpu"], ipAddress: "192.0.2.176", pxeMac: "02:00:00:00:07:02", bmcAddress: "198.51.100.128", bmcMethod: "ipmi", bmcUser: "admin", bmcPassword: "bmc-secret", bmcPrivilege: "operator", rootPassword: "root-secret-123", rootPasswordConfirm: "root-secret-123", bootMode: "uefi" });
    const response = await context.request("POST", "/api/platform/node-plans");
    assert.equal(response.status, 409);
    assert.equal(response.payload.code, "CREATE_ONLY_CONFLICT");
    assert.equal(configured, 0);
    assert.equal(context.database.listNodePlans().length, 1);
  } finally { context.close(); }
});

test("单节点新增会在调用 Confluent 前阻断节点组同名和 IPMI IP 冲突", async () => {
  let configured = 0;
  const context = harness(async () => ({ ok: true, stdout: "", stderr: "" }), {
    getOverview: async () => ({
      nodes: [{ name: "actual01", bmc: "198.51.100.135" }],
      groups: [{ name: "remotegrp" }]
    }),
    configureNodeIdentity: async () => { configured += 1; return { ok: true }; }
  });
  try {
    const workflow = context.database.createWorkflow({ name: "统一冲突预检", type: "add_nodes" });
    context.database.createNodeGroup({ name: "bc01", purpose: "一号刀箱" });
    context.database.createNodePlan({ workflowId: workflow.id, hostname: "node101", nodeGroups: ["cpu"], ipAddress: "192.0.2.176", pxeMac: "02:00:00:00:07:01", bmcAddress: "198.51.100.127" });
    const base = { workflowId: workflow.id, purpose: "计算节点", nodeGroups: ["cpu"], bmcMethod: "ipmi", bmcUser: "admin", bmcPassword: "bmc-secret", bmcPrivilege: "operator", rootPassword: "root-secret-123", rootPasswordConfirm: "root-secret-123", bootMode: "uefi" };

    context.setBody({ ...base, hostname: "bc01", ipAddress: "192.0.2.177", pxeMac: "02:00:00:00:07:02", bmcAddress: "198.51.100.128" });
    const localGroupConflict = await context.request("POST", "/api/platform/node-plans");
    assert.equal(localGroupConflict.status, 409, JSON.stringify(localGroupConflict.payload));
    assert.ok(localGroupConflict.payload.conflicts.some((item) => item.field === "hostname" && item.source === "node_group"));

    context.setBody({ ...base, hostname: "remotegrp", ipAddress: "192.0.2.178", pxeMac: "02:00:00:00:07:03", bmcAddress: "198.51.100.129" });
    const remoteGroupConflict = await context.request("POST", "/api/platform/node-plans");
    assert.equal(remoteGroupConflict.status, 409);
    assert.ok(remoteGroupConflict.payload.conflicts.some((item) => item.field === "hostname" && item.source === "confluent_group"));

    context.setBody({ ...base, hostname: "node102", ipAddress: "192.0.2.179", pxeMac: "02:00:00:00:07:04", bmcAddress: "198.51.100.127" });
    const plannedBmcConflict = await context.request("POST", "/api/platform/node-plans");
    assert.equal(plannedBmcConflict.status, 409);
    assert.ok(plannedBmcConflict.payload.conflicts.some((item) => item.field === "bmcAddress" && item.source === "database"));

    context.setBody({ ...base, hostname: "node103", ipAddress: "192.0.2.180", pxeMac: "02:00:00:00:07:05", bmcAddress: "198.51.100.135" });
    const actualBmcConflict = await context.request("POST", "/api/platform/node-plans");
    assert.equal(actualBmcConflict.status, 409);
    assert.ok(actualBmcConflict.payload.conflicts.some((item) => item.field === "bmcAddress" && item.source === "confluent"));
    assert.equal(configured, 0);
    assert.equal(context.database.listNodePlans().length, 1);
  } finally { context.close(); }
});

test("CSV 导入会阻断文件内重复的 IPMI IP 且不调用 Confluent", async () => {
  let configured = 0;
  const context = harness(async () => ({ ok: true, stdout: "", stderr: "" }), {
    configureNodeIdentity: async () => { configured += 1; return { ok: true }; }
  });
  try {
    const workflow = context.database.createWorkflow({ name: "CSV IPMI 冲突", type: "add_nodes" });
    const csv = `主机名,用途,节点组,规划 IP,PXE MAC,BMC/IPMI IP,IPMI用户,IPMI密码,root密码,IPMI权限,启动模式
node201,计算,cpu,192.0.2.201,02:00:00:00:08:01,198.51.100.145,admin,bmc-secret,root-secret-123,operator,uefi
node202,计算,cpu,192.0.2.202,02:00:00:00:08:02,198.51.100.145,admin,bmc-secret,root-secret-123,operator,uefi
`;
    context.setBody({ workflowId: workflow.id, csv, execute: true, confirmText: "2" });
    const response = await context.request("POST", "/api/platform/node-plans/import");
    assert.equal(response.status, 422);
    assert.ok(response.payload.errors.some((item) => /IPMI\/BMC IP/.test(item.message)));
    assert.equal(configured, 0);
    assert.equal(context.database.listNodePlans().length, 0);
  } finally { context.close(); }
});

test("CSV 预检会阻断文件内主机名与待创建节点组同名", async () => {
  let configured = 0;
  const context = harness(async () => ({ ok: true, stdout: "", stderr: "" }), {
    configureNodeIdentity: async () => { configured += 1; return { ok: true }; }
  });
  try {
    const workflow = context.database.createWorkflow({ name: "CSV 节点组同名", type: "add_nodes" });
    const csv = `主机名,用途,节点组,规划 IP,PXE MAC,BMC/IPMI IP,IPMI用户,IPMI密码,root密码,IPMI权限,启动模式
bc01,计算,cpu,192.0.2.211,02:00:00:00:08:11,198.51.100.155,admin,bmc-secret,root-secret-123,operator,uefi
node212,计算,bc01,192.0.2.212,02:00:00:00:08:12,198.51.100.156,admin,bmc-secret,root-secret-123,operator,uefi
`;
    context.setBody({ workflowId: workflow.id, csv });
    const response = await context.request("POST", "/api/platform/node-plans/import");
    assert.equal(response.status, 422);
    assert.ok(response.payload.errors.some((item) => /主机名.*节点组.*同名/.test(item.message)));
    assert.equal(configured, 0);
    assert.equal(context.database.getNodeGroupByName("bc01"), null);
  } finally { context.close(); }
});

test("节点组改名先同步 Confluent 并联动数据库引用", async () => {
  let renameRequest = null;
  const context = harness(async () => ({ ok: true, stdout: "", stderr: "" }), {
    getOverview: async () => ({
      nodes: [{ name: "bc01n01", groups: "bc01,cpu,all" }],
      groups: [{ name: "bc01", nodes: ["bc01n01"] }]
    }),
    renameNodeGroup: async (input) => { renameRequest = input; return { ok: true, updatedNodes: ["bc01n01"] }; }
  });
  try {
    const workflow = context.database.createWorkflow({ name: "组联动", type: "new_cluster" });
    const group = context.database.createNodeGroup({ name: "bc01", purpose: "一号刀箱" });
    context.database.createNodePlan({ workflowId: workflow.id, hostname: "bc01n01", nodeGroups: ["bc01", "cpu", "all"], ipAddress: "192.0.2.201", pxeMac: "02:00:00:00:08:01" });

    context.setBody({ name: "bc02", purpose: "二号刀箱", memberExpression: "bc02n[01-16]" });
    const response = await context.request("PUT", `/api/platform/node-groups/${group.id}`);
    assert.equal(response.status, 200);
    assert.equal(renameRequest.from, "bc01");
    assert.equal(renameRequest.to, "bc02");
    assert.deepEqual(renameRequest.nodes, [{ name: "bc01n01", groups: ["bc01", "cpu", "all"] }]);
    assert.deepEqual(context.database.listNodePlans(workflow.id)[0].nodeGroups, ["bc02", "cpu", "all"]);
    assert.equal(response.payload.group.affectedNodeCount, 1);
  } finally { context.close(); }
});

test("Confluent 节点组同步失败时数据库保持原组名", async () => {
  const context = harness(async () => ({ ok: true, stdout: "", stderr: "" }), {
    getOverview: async () => ({ nodes: [{ name: "gpu01", groups: "gpu,all" }], groups: [{ name: "gpu", nodes: ["gpu01"] }] }),
    renameNodeGroup: async () => ({ ok: false, message: "模拟同步失败", failedNode: "gpu01" })
  });
  try {
    const workflow = context.database.createWorkflow({ name: "失败保护", type: "new_cluster" });
    const group = context.database.getNodeGroupByName("gpu");
    context.database.createNodePlan({ workflowId: workflow.id, hostname: "gpu01", nodeGroups: ["gpu", "all"], ipAddress: "192.0.2.226", pxeMac: "02:00:00:00:09:01" });
    context.setBody({ name: "gpu2", purpose: "新组名" });
    const response = await context.request("PUT", `/api/platform/node-groups/${group.id}`);
    assert.equal(response.status, 502);
    assert.equal(response.payload.code, "CONFLUENT_GROUP_RENAME_FAILED");
    assert.equal(context.database.getNodeGroupByName("gpu2"), null);
    assert.deepEqual(context.database.listNodePlans(workflow.id)[0].nodeGroups, ["gpu", "all"]);
  } finally { context.close(); }
});

test("新增节点只写入 IPMI 凭据并忽略旧请求中的单节点 root 密码", async () => {
  let received = null;
  const context = harness(async () => ({ ok: true, stdout: "", stderr: "" }), { configureNodeIdentity: async (input) => { received = input; return { ok: true }; } });
  try {
    const workflow = context.database.createWorkflow({ name: "单节点规划", type: "add_nodes" });
    context.setBody({ workflowId: workflow.id, hostname: "gpu101", purpose: "GPU 节点", nodeGroups: ["gpu", "hpc", "all"], ipAddress: "192.0.2.201", pxeMac: "02:00:00:00:04:01", bmcAddress: "198.51.100.173", bmcMethod: "ipmi", bmcUser: "admin", bmcPassword: "bmc-secret", bmcPrivilege: "administrator", rootPassword: "root-secret-123", rootPasswordConfirm: "root-secret-123", bootMode: "uefi" });
    const response = await context.request("POST", "/api/platform/node-plans");
    assert.equal(response.status, 201);
    assert.equal(received.bmcPassword, "bmc-secret");
    assert.equal(received.rootPassword, "");
    assert.equal(response.payload.node.bmcCredentialConfigured, true);
    assert.equal(response.payload.node.rootCredentialConfigured, false);
    assert.equal(JSON.stringify(response.payload).includes("bmc-secret"), false);
    assert.equal(JSON.stringify(response.payload).includes("root-secret-123"), false);
  } finally { context.close(); }
});

test("IPMI 不可达时批量电源操作在预览阶段被阻止", async () => {
  const context = harness(async (command) => {
    if (command === "nodelist") return { ok: true, stdout: "n001\n", stderr: "" };
    if (command === "nodepower") return { ok: false, stdout: "", stderr: "timeout" };
    return { ok: true, stdout: "", stderr: "" };
  });
  try {
    context.setBody({ action: "power_on", target: "n001" });
    const preview = await context.request("POST", "/api/platform/operations/preview");
    assert.equal(preview.status, 409);
    assert.equal(preview.payload.code, "BMC_NOT_READY");
  } finally { context.close(); }
});

test("虚拟机重装使用 prepare-only，成功后再由管理员手动 PXE 启动", async () => {
  const calls = [];
  const context = harness(async (command, args) => {
    calls.push([command, args]);
    if (command === "nodelist") return { ok: true, stdout: "compute001\n", stderr: "" };
    if (command === "nodeattrib") return { ok: true, stdout: "compute001: net.hwaddr: 02:00:00:00:01:01\ncompute001: net.ipv4_address: 192.0.2.250\n", stderr: "" };
    if (command === "nodegroupattrib") return { ok: true, stdout: "everything: crypted.rootpassword: ********\n", stderr: "" };
    return { ok: true, stdout: "prepared", stderr: "", command: `${command} ${args.join(" ")}` };
  }, { getPxePreflight: async () => ({ readyProfiles: ["rhel-9-x86_64-default"] }) });
  try {
    context.setBody({ action: "reinstall_prepare", target: "compute001", profileName: "rhel-9-x86_64-default" });
    const preview = await context.request("POST", "/api/platform/operations/preview");
    assert.equal(preview.status, 200);
    assert.equal(preview.payload.plan.commandPreview, "nodedeploy -n -p compute001 rhel-9-x86_64-default");

    context.setBody({ action: "reinstall_prepare", target: "compute001", profileName: "rhel-9-x86_64-default", execute: true, confirmText: "compute001" });
    const execute = await context.request("POST", "/api/platform/operations/execute");
    assert.equal(execute.status, 202);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual(calls.at(-1), ["nodedeploy", ["-n", "-p", "compute001", "rhel-9-x86_64-default"]]);
  } finally { context.close(); }
});

test("重装操作在 Profile 未通过 PXE 预检时被阻止", async () => {
  const context = harness(async (command) => command === "nodelist" ? { ok: true, stdout: "n001\n", stderr: "" } : { ok: true, stdout: "", stderr: "" }, {
    getPxePreflight: async () => ({ readyProfiles: ["safe-profile"] })
  });
  try {
    context.setBody({ action: "reinstall_prepare", target: "n001", profileName: "broken-profile" });
    const preview = await context.request("POST", "/api/platform/operations/preview");
    assert.equal(preview.status, 409);
    assert.equal(preview.payload.code, "PROFILE_NOT_READY");
  } finally { context.close(); }
});

test("重装操作在全局 PXE root 密码缺失时被阻止", async () => {
  const context = harness(async (command) => {
    if (command === "nodelist") return { ok: true, stdout: "compute001\n", stderr: "" };
    if (command === "nodeattrib") return { ok: true, stdout: "compute001: net.hwaddr: 02:00:00:00:01:01\ncompute001: net.ipv4_address: 192.0.2.250\n", stderr: "" };
    if (command === "nodegroupattrib") return { ok: true, stdout: "everything: crypted.rootpassword:\n", stderr: "" };
    return { ok: true, stdout: "", stderr: "" };
  }, { getPxePreflight: async () => ({ readyProfiles: ["rhel-9-x86_64-default"] }) });
  try {
    context.setBody({ action: "reinstall_prepare", target: "compute001", profileName: "rhel-9-x86_64-default" });
    const preview = await context.request("POST", "/api/platform/operations/preview");
    assert.equal(preview.status, 409);
    assert.equal(preview.payload.code, "PXE_ROOT_PASSWORD_NOT_CONFIGURED");
    assert.match(preview.payload.message, /服务配置/);
  } finally { context.close(); }
});

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createPlatformDatabase } from "./database.js";

function withDatabase(run) {
  const directory = mkdtempSync(path.join(tmpdir(), "confluent-ui-db-"));
  const database = createPlatformDatabase(path.join(directory, "platform.db"));
  try {
    return run(database);
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

test("默认节点组只初始化一次且管理员删除后不会恢复", () => {
  const directory = mkdtempSync(path.join(tmpdir(), "confluent-ui-db-seed-"));
  const file = path.join(directory, "platform.db");
  const first = createPlatformDatabase(file);
  assert.deepEqual(first.listNodeGroups().map((group) => group.name), ["ai", "all", "cpu", "fat", "gpu", "hpc", "mpi"]);
  const gpu = first.getNodeGroupByName("gpu");
  assert.equal(first.deleteNodeGroup(gpu.id), true);
  first.close();
  const second = createPlatformDatabase(file);
  try {
    assert.equal(second.getNodeGroupByName("gpu"), null);
    assert.equal(second.listNodeGroups().length, 6);
  } finally {
    second.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

test("节点规划保存多个组且不保存明文凭据", () => withDatabase((database) => {
  const workflow = database.createWorkflow({ name: "多组规划", type: "new_cluster" });
  const node = database.createNodePlan({
    workflowId: workflow.id,
    hostname: "bc0101",
    nodeGroups: ["cpu", "hpc", "all"],
    ipAddress: "192.0.2.36",
    pxeMac: "02:00:00:00:01:11",
    bmcAddress: "198.51.100.29",
    bmcCredentialConfigured: true,
    rootCredentialConfigured: true
  });
  assert.deepEqual(node.nodeGroups, ["cpu", "hpc", "all"]);
  assert.equal(node.bmcCredentialConfigured, true);
  assert.equal(node.rootCredentialConfigured, true);
  assert.equal(Object.hasOwn(node, "bmcPassword"), false);
}));

test("节点组名与节点主机名双向不可冲突，已分配组不可删除", () => withDatabase((database) => {
  const workflow = database.createWorkflow({ name: "冲突校验", type: "add_nodes" });
  const group = database.createNodeGroup({ name: "bc01", purpose: "一号刀箱", memberExpression: "bc01n[01-16]" });
  assert.throws(() => database.createNodePlan({ workflowId: workflow.id, hostname: "bc01", nodeGroups: ["cpu"], ipAddress: "192.0.2.51", pxeMac: "02:00:00:00:02:01" }), /节点组同名/);
  database.createNodePlan({ workflowId: workflow.id, hostname: "bc01n01", nodeGroups: ["bc01", "cpu"], ipAddress: "192.0.2.52", pxeMac: "02:00:00:00:02:02" });
  assert.throws(() => database.createNodeGroup({ name: "bc01n01", purpose: "冲突" }), /节点主机名同名/);
  assert.throws(() => database.deleteNodeGroup(group.id), /仍被.*节点使用/);
}));

test("节点组改名会事务联动节点规划和脚本分配", () => withDatabase((database) => {
  const workflow = database.createWorkflow({ name: "组改名", type: "new_cluster" });
  const group = database.createNodeGroup({ name: "bc01", purpose: "一号刀箱" });
  database.createNodePlan({ workflowId: workflow.id, hostname: "bc01n01", nodeGroups: ["bc01", "cpu", "all"], ipAddress: "192.0.2.126", pxeMac: "02:00:00:00:05:01" });
  const script = database.createScript({ name: "刀箱基线", slug: "bc-baseline", category: "postscript", language: "bash", stage: "firstboot" });
  const version = database.createScriptVersion(script.id, { version: 1, content: "#!/bin/bash\ntrue\n" });
  database.createAssignment({ scopeType: "group", scopeName: "bc01", scriptId: script.id, versionId: version.id });

  const renamed = database.updateNodeGroup(group.id, { name: "bc02", purpose: "二号刀箱", memberExpression: "bc02n[01-16]" });
  assert.equal(renamed.name, "bc02");
  assert.equal(renamed.renamedFrom, "bc01");
  assert.equal(renamed.affectedNodeCount, 1);
  assert.deepEqual(database.listNodePlans(workflow.id)[0].nodeGroups, ["bc02", "cpu", "all"]);
  assert.equal(database.listAssignments()[0].scopeName, "bc02");
  assert.equal(database.getNodeGroupByName("bc01"), null);
}));

test("数据库迁移后可以保存工作流和节点规划", () => withDatabase((database) => {
  const workflow = database.createWorkflow({ name: "GPU 集群首装", type: "new_cluster" });
  const node = database.createNodePlan({
    workflowId: workflow.id,
    hostname: "gpu001",
    purpose: "GPU 计算",
    nodeGroup: "gpu",
    ipAddress: "192.0.2.251",
    pxeMac: "02:00:00:00:01:02",
    bmcAddress: "198.51.100.251",
    bmcUserRef: "confluent:bmcuser",
    bmcPasswordRef: "confluent:bmcpass",
    rootPasswordRef: "confluent:crypted.rootpassword",
    bootMode: "uefi"
  });

  assert.equal(workflow.status, "draft");
  assert.equal(node.hostname, "gpu001");
  assert.equal(node.pxeMac, "02:00:00:00:01:02");
  assert.equal(database.listNodePlans(workflow.id).length, 1);
  assert.equal(Object.hasOwn(node, "bmcPassword"), false);
}));

test("PXE MAC、主机名、业务 IP 和 IPMI IP 在节点规划中不可重复", () => withDatabase((database) => {
  const workflow = database.createWorkflow({ name: "扩容", type: "add_nodes" });
  database.createNodePlan({
    workflowId: workflow.id,
    hostname: "c001",
    ipAddress: "192.0.2.1",
    pxeMac: "02:00:00:00:00:01",
    bmcAddress: "198.51.100.1"
  });

  assert.throws(() => database.createNodePlan({
    workflowId: workflow.id,
    hostname: "c002",
    ipAddress: "192.0.2.2",
    pxeMac: "02-00-00-00-00-01"
  }), /PXE MAC.*存在/);
  assert.throws(() => database.createNodePlan({
    workflowId: workflow.id,
    hostname: "c001",
    ipAddress: "192.0.2.3",
    pxeMac: "02:00:00:00:00:03"
  }), /主机名.*存在/);
  assert.throws(() => database.createNodePlan({
    workflowId: workflow.id,
    hostname: "c004",
    ipAddress: "192.0.2.1",
    pxeMac: "02:00:00:00:00:04"
  }), /IP 地址.*存在/);
  assert.throws(() => database.createNodePlan({
    workflowId: workflow.id,
    hostname: "c005",
    ipAddress: "192.0.2.5",
    pxeMac: "02:00:00:00:00:05",
    bmcAddress: "198.51.100.1"
  }), /IPMI\/BMC IP.*存在/);
}));

test("脚本仓库保存版本且发布版本不可被覆盖", () => withDatabase((database) => {
  const script = database.createScript({
    name: "配置 chrony",
    slug: "configure-chrony",
    category: "postscript",
    language: "bash",
    stage: "firstboot",
    description: "安装后配置时间同步"
  });
  const version = database.createScriptVersion(script.id, {
    version: 1,
    content: "#!/bin/bash\nset -euo pipefail\nsystemctl enable --now chronyd\n",
    riskLevel: "medium"
  });
  database.publishScriptVersion(script.id, version.id);

  const stored = database.getScript(script.id);
  assert.equal(stored.status, "published");
  assert.equal(stored.currentVersion.id, version.id);
  assert.throws(() => database.updateScriptVersion(version.id, { content: "echo changed" }), /已发布版本不可修改/);
}));

test("安装模板保存分区、软件包、服务和时区", () => withDatabase((database) => {
  const image = database.createImage({
    name: "RHEL 8.9 x86_64",
    osFamily: "rhel",
    version: "8.9",
    arch: "x86_64",
    profileName: "rhel-9-x86_64-default",
    sourcePath: "/var/lib/confluent/public/os/rhel-9-x86_64-default"
  });
  const template = database.createTemplate({
    name: "GPU 计算节点标准模板",
    imageId: image.id,
    profileName: image.profileName,
    timezone: "Asia/Shanghai",
    partitioning: "clearpart --all --initlabel\nautopart --type=lvm",
    packages: ["@core", "chrony"],
    services: ["sshd", "chronyd"],
    syncFiles: ["/etc/hosts", "/etc/security/limits.conf"]
  });

  assert.deepEqual(template.packages, ["@core", "chrony"]);
  assert.deepEqual(template.services, ["sshd", "chronyd"]);
  assert.deepEqual(template.syncFiles, ["/etc/hosts", "/etc/security/limits.conf"]);
  assert.match(template.partitioning, /autopart/);
}));

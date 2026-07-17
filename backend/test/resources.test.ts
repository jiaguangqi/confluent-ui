import assert from "node:assert/strict";
import test from "node:test";
import { createResourceRepository } from "../src/modules/resources/repository.js";
import { createResourceSyncService } from "../src/modules/resources/sync-service.js";
import { createBmcCredentialService, createResourceStatusService, createRootCredentialService } from "../src/modules/resources/status-service.js";

test("Confluent 资源同步构建节点、组和成员关系且不删除外部对象", async () => {
  let applied: unknown = null;
  const service = createResourceSyncService({
    confluent: {
      listNodes: async (target = "everything") => target === "gpu" ? ["gpu01"] : ["gpu01", "login01"],
      listGroups: async () => ["everything", "gpu"]
    },
    repository: {
      applySnapshot: async (snapshot) => { applied = snapshot; return { nodes: 2, groups: 2, memberships: 3 }; }
    }
  });
  const result = await service.sync();
  assert.deepEqual(applied, {
    nodes: ["gpu01", "login01"],
    groups: [
      { name: "everything", members: ["gpu01", "login01"] },
      { name: "gpu", members: ["gpu01"] }
    ]
  });
  assert.deepEqual(result, { nodes: 2, groups: 2, memberships: 3 });
});

test("节点名与节点组名冲突时同步前阻断", async () => {
  const service = createResourceSyncService({
    confluent: { listNodes: async () => ["gpu"], listGroups: async () => ["gpu"] },
    repository: { applySnapshot: async () => ({ nodes: 0, groups: 0, memberships: 0 }) }
  });
  await assert.rejects(() => service.sync(), /节点名与节点组名冲突/);
});

test("资源仓储在一个事务内增量写入且不执行节点或组删除", async () => {
  const statements: Array<{ text: string; values?: unknown[] }> = [];
  const client = {
    async query(text: string, values?: unknown[]) {
      statements.push({ text, values });
      if (text.includes("SELECT id FROM clusters")) return { rows: [{ id: "cluster-1" }] };
      if (text.includes("SELECT id,name FROM nodes")) return { rows: [{ id: "node-1", name: "gpu01" }, { id: "node-2", name: "login01" }] };
      if (text.includes("SELECT id,name FROM node_groups")) return { rows: [{ id: "group-1", name: "everything" }, { id: "group-2", name: "gpu" }] };
      return { rows: [] };
    },
    release() {}
  };
  const pool = { async connect() { return client; } };
  const repository = createResourceRepository(pool);
  const result = await repository.applySnapshot({
    nodes: ["gpu01", "login01"],
    groups: [
      { name: "everything", members: ["gpu01", "login01"] },
      { name: "gpu", members: ["gpu01"] }
    ]
  });

  assert.deepEqual(result, { nodes: 2, groups: 2, memberships: 3 });
  assert.equal(statements[0]?.text, "BEGIN");
  assert.equal(statements.at(-1)?.text, "COMMIT");
  assert.equal(statements.some((item) => /DELETE\s+FROM\s+(nodes|node_groups)/i.test(item.text)), false);
  assert.equal(statements.filter((item) => item.text.includes("INSERT INTO node_group_memberships")).length, 3);
});

test("资源列表将节点组、PXE 和 BMC 信息整理为稳定 API 契约", async () => {
  const pool = {
    async query(text: string) {
      if (text.includes("FROM nodes n")) return { rows: [{
        id: "node-1", name: "gpu01", purpose: "GPU 计算", lifecycle_state: "maintenance", power_state: "unknown",
        os_profile: "legacy-rocky", sync_status: "synced", groups: ["all", "gpu"], pxe_mac: "02:00:00:33:44:55",
        planned_ip: "192.0.2.250", bmc_address: "198.51.100.250", bmc_ready: true, root_ready: true,
        role_id: "role-1", role_name: "GPU 计算节点", updated_at: "2026-07-11T00:00:00.000Z"
      }] };
      if (text.includes("FROM node_groups g")) return { rows: [{ id: "group-1", name: "gpu", description: "GPU 节点", source: "confluent", sync_status: "synced", members: ["gpu01"], updated_at: "2026-07-11T00:00:00.000Z" }] };
      return { rows: [{ id: "role-1", slug: "gpu-compute", name: "GPU 计算节点", description: "GPU 加速计算", node_count: "1" }] };
    }
  };
  const repository = createResourceRepository(pool as never);
  const nodes = await repository.listNodes();
  const groups = await repository.listGroups();
  const roles = await repository.listRoles();
  assert.deepEqual(nodes[0]?.groups, ["all", "gpu"]);
  assert.equal(nodes[0]?.bmcReady, true);
  assert.equal(nodes[0]?.rootReady, true);
  assert.deepEqual(nodes[0]?.role, { id: "role-1", name: "GPU 计算节点" });
  assert.deepEqual(groups[0]?.members, ["gpu01"]);
  assert.equal(roles[0]?.nodeCount, 1);
});

test("资源列表返回不带 CIDR 后缀的 PXE 和 BMC 地址", async () => {
  const pool = {
    async query(text: string) {
      assert.match(text, /host\(pxe\.ipv4_address\)\s+AS\s+planned_ip/i);
      assert.match(text, /host\(bmc\.address\)\s+AS\s+bmc_address/i);
      return { rows: [] };
    }
  };
  const repository = createResourceRepository(pool as never);
  await repository.listNodes();
});

test("编辑节点规划在单个事务中更新多组、PXE 和 BMC", async () => {
  const statements: Array<{ text: string; values?: unknown[] }> = [];
  const client = {
    async query(text: string, values?: unknown[]) {
      statements.push({ text, values });
      if (text.includes("SELECT id,cluster_id FROM nodes")) return { rows: [{ id: "node-1", cluster_id: "cluster-1" }] };
      if (text.includes("SELECT id,name FROM node_groups")) return { rows: [{ id: "group-1", name: "gpu" }, { id: "group-2", name: "all" }] };
      if (text.includes("SELECT id FROM node_roles")) return { rows: [{ id: "role-1" }] };
      return { rows: [] };
    }, release() {}
  };
  const repository = createResourceRepository({ async connect() { return client; }, async query() { return { rows: [] }; } });
  const result = await repository.updateNode("node-1", {
    purpose: "GPU 计算", roleId: "role-1", groups: ["gpu", "all"], plannedIp: "192.0.2.250", pxeMac: "02:00:00:00:01:01",
    bmcAddress: "198.51.100.250", osProfile: "rhel-9-x86_64-default", bootMode: "uefi"
  });
  assert.deepEqual(result, { id: "node-1" });
  assert.equal(statements[0]?.text, "BEGIN");
  assert.equal(statements.at(-1)?.text, "COMMIT");
  assert.equal(statements.filter((item) => item.text.includes("INSERT INTO node_group_memberships")).length, 2);
  assert.equal(statements.some((item) => item.text.includes("INSERT INTO node_role_assignments")), true);
  assert.equal(statements.some((item) => item.text.includes("INSERT INTO node_interfaces")), true);
  assert.equal(statements.some((item) => item.text.includes("INSERT INTO bmc_endpoints")), true);
});

test("编辑节点规划为 jsonb 中的启动模式显式声明文本类型", async () => {
  const client = {
    async query(text: string) {
      if (text.includes("SELECT id,cluster_id FROM nodes")) return { rows: [{ id: "node-1", cluster_id: "cluster-1" }] };
      if (text.includes("SELECT id,name FROM node_groups")) return { rows: [] };
      if (text.includes("jsonb_build_object") && !text.includes("$4::text")) {
        throw Object.assign(new Error("could not determine data type of parameter $4"), { code: "42P18" });
      }
      return { rows: [] };
    },
    release() {}
  };
  const repository = createResourceRepository({ async connect() { return client; }, async query() { return { rows: [] }; } });
  await repository.updateNode("node-1", {
    purpose: "GPU 计算", roleId: "", groups: [], plannedIp: "", pxeMac: "", bmcAddress: "", osProfile: "rhel-9-x86_64-default", bootMode: "uefi"
  });
});

test("删除仍被节点引用的组会被仓储阻止", async () => {
  const repository = createResourceRepository({
    async connect() { throw new Error("not used"); },
    async query(text: string) {
      if (text.includes("node_group_memberships")) return { rows: [{ count: "2" }] };
      return { rows: [] };
    }
  } as never);
  await assert.rejects(() => repository.deleteGroup("group-1"), (error: unknown) => (error as { code?: string }).code === "RESOURCE_GROUP_IN_USE");
});

test("节点状态分别聚合真实电源、OS 网络和 BMC 网络", async () => {
  let persisted: unknown = null;
  const service = createResourceStatusService({
    confluent: { listPower: async () => [{ node: "gpu01", state: "on" }], getDeploymentStatus: async () => "gpu01: completed: complete\ngpu02: pending: installing" },
    repository: {
      listNodes: async () => [{ id: "node-1", name: "gpu01", plannedIp: "203.0.113.10", bmcAddress: "203.0.113.110" }, { id: "node-2", name: "gpu02", plannedIp: "", bmcAddress: "" }],
      updateRuntimeStates: async (value) => { persisted = value; }
    },
    probe: async (address) => address === "203.0.113.10",
    ttlMs: 0
  });
  const result = await service.get();
  assert.deepEqual(result.map(({ checkedAt: _checkedAt, ...item }) => item), [
    { nodeId: "node-1", node: "gpu01", power: "on", osNetwork: "reachable", bmcNetwork: "unreachable" },
    { nodeId: "node-2", node: "gpu02", power: "unknown", osNetwork: "unconfigured", bmcNetwork: "unconfigured" }
  ]);
  assert.deepEqual(persisted, [
    { id: "node-1", power: "on", lifecycle: "running" },
    { id: "node-2", power: "unknown", lifecycle: "installing" }
  ]);
});

test("IPMI 凭据服务从数据库读取节点地址并在 Confluent 成功后标记状态", async () => {
  let configured: unknown = null;
  let marked: unknown = null;
  const service = createBmcCredentialService({
    confluent: { configureBmcCredentials: async (input) => { configured = input; } },
    repository: {
      getNodeCredentialTarget: async () => ({ id: "node-1", name: "gpu01", bmcAddress: "203.0.113.110" }),
      markBmcCredentialConfigured: async (id, input) => { marked = { id, ...input }; }
    }
  });
  await service.configure("node-1", { method: "ipmi", privilege: "operator", username: "ADMIN", password: "secret" });
  assert.deepEqual(configured, { node: "gpu01", address: "203.0.113.110", method: "ipmi", privilege: "operator", username: "ADMIN", password: "secret" });
  assert.deepEqual(marked, { id: "node-1", method: "ipmi", privilege: "operator" });
});

test("root 凭据服务写入 Confluent 后只标记配置状态", async () => {
  let configured: unknown = null;
  let marked = "";
  const service = createRootCredentialService({
    confluent: { configureRootPassword: async (input) => { configured = input; } },
    repository: {
      getNodeCredentialTarget: async () => ({ id: "node-1", name: "gpu01", bmcAddress: "" }),
      markRootCredentialConfigured: async (id) => { marked = id; }
    }
  });
  await service.configure("node-1", "root-secret-123");
  assert.deepEqual(configured, { node: "gpu01", password: "root-secret-123" });
  assert.equal(marked, "node-1");
});

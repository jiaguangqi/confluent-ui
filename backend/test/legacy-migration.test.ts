import assert from "node:assert/strict";
import test from "node:test";
import { buildLegacyMigrationPreview, parseSqliteCsv, type LegacySnapshot, type PlatformState } from "../src/modules/migration/legacy-preview.js";

function emptySnapshot(): LegacySnapshot {
  return { workflows: [], nodePlans: [], nodeGroups: [], osImages: [], installTemplates: [], scripts: [], scriptVersions: [], scriptAssignments: [], jobs: [] };
}

function platformState(): PlatformState {
  return {
    nodes: [{ id: "node-1", name: "gpu01" }],
    groups: [{ id: "group-1", name: "gpu" }],
    interfaces: [{ nodeId: "node-1", mac: "02:00:00:00:01:01", ip: "192.0.2.250" }],
    bmcEndpoints: [{ nodeId: "node-1", address: "198.51.100.250" }],
    imageProfiles: ["rhel-9-x86_64-default"],
    templateNames: [],
    scriptSlugs: [],
    deploymentCount: 0,
    jobCount: 0
  };
}

test("旧库盘点识别可合并节点并且不把同节点字段判为冲突", () => {
  const snapshot = emptySnapshot();
  snapshot.nodePlans.push({
    id: "legacy-node-1", hostname: "gpu01", ip_address: "192.0.2.250", pxe_mac: "02-00-00-00-01-01",
    bmc_address: "198.51.100.250", node_groups_json: '["gpu"]'
  });
  const report = buildLegacyMigrationPreview(snapshot, platformState(), { databaseName: "platform.db", sizeBytes: 1024, updatedAt: "2026-07-11T00:00:00.000Z" }, "2026-07-11T01:00:00.000Z");
  assert.equal(report.ready, true);
  assert.equal(report.resources.find((item) => item.key === "nodes")?.mergeCount, 1);
  assert.equal(report.totals.blockingIssues, 0);
  assert.doesNotMatch(JSON.stringify(report), /\/var\/lib|password_ref/);
});

test("旧库盘点阻断节点组同名和跨节点唯一字段冲突", () => {
  const snapshot = emptySnapshot();
  snapshot.nodePlans.push({ id: "legacy-node-2", hostname: "cpu01", ip_address: "192.0.2.250", pxe_mac: "02:00:00:33:44:55", bmc_address: "198.51.100.251", node_group: "gpu01" });
  snapshot.nodeGroups.push({ id: "legacy-group-1", name: "gpu01" });
  const report = buildLegacyMigrationPreview(snapshot, platformState(), { databaseName: "platform.db", sizeBytes: 1024, updatedAt: "2026-07-11T00:00:00.000Z" });
  assert.equal(report.ready, false);
  assert.ok(report.issues.some((issue) => issue.code === "PLATFORM_UNIQUE_CONFLICT" && issue.field === "ip_address"));
  assert.ok(report.issues.some((issue) => issue.code === "GROUP_NODE_NAME_CONFLICT"));
  assert.ok(report.resources.find((item) => item.key === "groups")?.status === "blocked");
});

test("旧库盘点提示缺失节点组和模板镜像引用", () => {
  const snapshot = emptySnapshot();
  snapshot.nodePlans.push({ id: "legacy-node-3", hostname: "cpu01", ip_address: "192.0.2.251", pxe_mac: "02:00:00:33:44:55", node_groups_json: '["missing"]' });
  snapshot.installTemplates.push({ id: "template-1", name: "rhel-compute", image_id: "missing-image" });
  const report = buildLegacyMigrationPreview(snapshot, platformState(), { databaseName: "platform.db", sizeBytes: 1024, updatedAt: "2026-07-11T00:00:00.000Z" });
  assert.equal(report.ready, true);
  assert.equal(report.totals.warnings, 2);
  assert.ok(report.issues.every((issue) => issue.severity === "warning"));
});

test("SQLite CSV 兼容旧版 sqlite3 并保留逗号、引号和换行", () => {
  const rows = parseSqliteCsv('id,name,content\n1,"GPU,节点","echo ""ready""\necho done"\n');
  assert.deepEqual(rows, [{ id: "1", name: "GPU,节点", content: 'echo "ready"\necho done' }]);
});

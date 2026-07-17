import assert from "node:assert/strict";
import test from "node:test";
import { createDashboardService } from "../src/modules/dashboard/service.js";

test("总览聚合真实 Confluent 数量、服务、磁盘、任务和告警", async () => {
  let taskSyncs = 0;
  const service = createDashboardService({
    confluent: {
      listNodes: async () => ["node01", "node02", "node03", "node04", "node05", "node06", "node07"],
      listGroups: async () => ["all", "everything", "test", "vmware"],
      listDeploymentProfiles: async () => ({ distributions: ["rhel-8.9-x86_64"], profiles: ["rhel-default", "legacy-rhel", "legacy-rocky"] })
    },
    repository: {
      getRoleCount: async () => 6,
      getNodeSummary: async () => ({ running: 5, installing: 1, poweredOff: 0, maintenance: 1 }),
      getActiveTasks: async () => [{ id: "task-1", name: "部署 Rocky Linux", status: "running", progress: 60, target: "node02,node03", stage: "安装软件包", createdAt: "2026-07-11T02:00:00.000Z" }],
      getRecentTasks: async () => [{ id: "task-0", name: "同步镜像", status: "completed", progress: 100, target: "", stage: "", createdAt: "2026-07-11T01:00:00.000Z" }],
      getOpenAlerts: async () => []
    },
    getServices: async () => [
      { key: "confluent", name: "Confluent", status: "healthy", summary: "正常", latencyMs: 12, evidence: { units: {}, ports: [4005] } },
      { key: "dns", name: "DNS", status: "failed", summary: "DNS 服务不可用", latencyMs: null, evidence: { units: {}, ports: [] } }
    ],
    getDisk: async () => ({ mount: "/", totalBytes: 91_000_000_000, usedBytes: 50_000_000_000, availableBytes: 41_000_000_000, usedPercent: 56 }),
    syncTasks: async () => { taskSyncs += 1; },
    now: () => new Date("2026-07-11T02:24:30.000Z")
  });

  const dashboard = await service.getDashboard();
  assert.deepEqual(dashboard.metrics, { nodes: 7, nodeGroups: 4, nodeRoles: 6, osImages: 3 });
  assert.equal(dashboard.nodeSummary.installing, 1);
  assert.equal(dashboard.disk.usedPercent, 56);
  assert.equal(dashboard.activeTasks.length, 1);
  assert.equal(dashboard.recentTasks.length, 1);
  assert.equal(dashboard.alerts[0]?.title, "DNS 服务不可用");
  assert.equal(dashboard.updatedAt, "2026-07-11T02:24:30.000Z");
  assert.equal(taskSyncs, 1);
});

test("部分探测失败时返回真实可用数据并标记 unknown", async () => {
  const service = createDashboardService({
    confluent: {
      listNodes: async () => { throw new Error("timeout"); },
      listGroups: async () => ["everything"],
      listDeploymentProfiles: async () => ({ distributions: [], profiles: [] })
    },
    repository: {
      getRoleCount: async () => 6,
      getNodeSummary: async () => ({ running: 0, installing: 0, poweredOff: 0, maintenance: 0 }),
      getActiveTasks: async () => [],
      getRecentTasks: async () => [],
      getOpenAlerts: async () => []
    },
    getServices: async () => [],
    getDisk: async () => ({ mount: "/", totalBytes: 0, usedBytes: 0, availableBytes: 0, usedPercent: 0 }),
    now: () => new Date("2026-07-11T02:24:30.000Z")
  });
  const dashboard = await service.getDashboard();
  assert.equal(dashboard.metrics.nodes, 0);
  assert.equal(dashboard.sourceStatus.confluent, "failed");
  assert.match(dashboard.sourceStatus.message, /timeout/);
});

test("节点实时状态同步缓慢时不阻塞总览快照", async () => {
  let statusSyncStarted = 0;
  let releaseStatusSync: (() => void) | undefined;
  const statusSync = new Promise<void>((resolve) => { releaseStatusSync = resolve; });
  const service = createDashboardService({
    confluent: {
      listNodes: async () => ["node01"],
      listGroups: async () => ["everything"],
      listDeploymentProfiles: async () => ({ distributions: ["rhel-8.9-x86_64"], profiles: ["rhel-default"] })
    },
    repository: {
      getRoleCount: async () => 1,
      getNodeSummary: async () => ({ running: 1, installing: 0, poweredOff: 0, maintenance: 0 }),
      getActiveTasks: async () => [],
      getRecentTasks: async () => [],
      getOpenAlerts: async () => []
    },
    getServices: async () => [],
    getDisk: async () => ({ mount: "/", totalBytes: 100, usedBytes: 40, availableBytes: 60, usedPercent: 40 }),
    syncNodeStatus: async () => { statusSyncStarted += 1; await statusSync; }
  });

  const result = await Promise.race([
    service.getDashboard().then(() => "dashboard"),
    new Promise<string>((resolve) => setTimeout(() => resolve("timeout"), 50))
  ]);

  assert.equal(result, "dashboard");
  assert.equal(statusSyncStarted, 1);
  releaseStatusSync?.();
});

test("并发打开总览时只启动一次节点状态同步", async () => {
  let statusSyncStarted = 0;
  let releaseStatusSync: (() => void) | undefined;
  const statusSync = new Promise<void>((resolve) => { releaseStatusSync = resolve; });
  const service = createDashboardService({
    confluent: {
      listNodes: async () => ["node01"],
      listGroups: async () => ["everything"],
      listDeploymentProfiles: async () => ({ distributions: [], profiles: [] })
    },
    repository: {
      getRoleCount: async () => 0,
      getNodeSummary: async () => ({ running: 1, installing: 0, poweredOff: 0, maintenance: 0 }),
      getActiveTasks: async () => [],
      getRecentTasks: async () => [],
      getOpenAlerts: async () => []
    },
    getServices: async () => [],
    getDisk: async () => ({ mount: "/", totalBytes: 0, usedBytes: 0, availableBytes: 0, usedPercent: 0 }),
    syncNodeStatus: async () => { statusSyncStarted += 1; await statusSync; }
  });

  await Promise.all([service.getDashboard(), service.getDashboard(), service.getDashboard()]);
  assert.equal(statusSyncStarted, 1);
  releaseStatusSync?.();
});

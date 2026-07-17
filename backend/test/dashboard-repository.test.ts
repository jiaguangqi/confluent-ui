import assert from "node:assert/strict";
import test from "node:test";
import { createDashboardRepository } from "../src/modules/dashboard/repository.js";
import { parseDiskUsage } from "../src/adapters/disk.js";

test("系统盘输出转换为字节和百分比", () => {
  assert.deepEqual(parseDiskUsage("97677312 53687091 43990221 56% /"), {
    mount: "/",
    totalBytes: 97_677_312,
    usedBytes: 53_687_091,
    availableBytes: 43_990_221,
    usedPercent: 56
  });
});

test("Dashboard repository 将生命周期和任务行映射为前端契约", async () => {
  const pool = {
    async query(text: string) {
      if (text.includes("FROM node_roles")) return { rows: [{ count: "6" }] };
      if (text.includes("FROM nodes") && text.includes("GROUP BY")) return { rows: [{ lifecycle_state: "running", count: "5" }, { lifecycle_state: "maintenance", count: "1" }] };
      if (text.includes("FROM jobs") && text.includes("queued','running")) return { rows: [{ id: "j1", name: "部署", status: "running", progress: 60, target_expression: "node[01-02]", stage: "PXE 引导", created_at: "2026-07-11T02:00:00.000Z" }] };
      if (text.includes("FROM jobs")) return { rows: [] };
      if (text.includes("FROM alerts")) return { rows: [] };
      return { rows: [] };
    }
  };
  const repository = createDashboardRepository(pool);
  assert.equal(await repository.getRoleCount(), 6);
  assert.deepEqual(await repository.getNodeSummary(), { running: 5, installing: 0, poweredOff: 0, maintenance: 1 });
  assert.equal((await repository.getActiveTasks())[0]?.stage, "PXE 引导");
});

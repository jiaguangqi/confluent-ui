import assert from "node:assert/strict";
import test from "node:test";
import { reconcileDeploymentState, syncLegacyJobRows } from "../src/modules/jobs/legacy-sync.js";

test("Confluent 部署状态覆盖旧任务仅表示命令下发完成的状态", () => {
  assert.deepEqual(reconcileDeploymentState("compute001: pending: rhel (installing)"), {
    status: "running", progress: 65, stage: "正在安装操作系统", message: "Confluent 正在安装操作系统。"
  });
  assert.deepEqual(reconcileDeploymentState("compute001: completed: rhel-9-x86_64-default"), {
    status: "completed", progress: 100, stage: "安装完成", message: "Confluent 已确认操作系统安装完成。"
  });
});

test("旧版任务幂等写入 PostgreSQL 且不复制命令参数", async () => {
  const calls: Array<{ text: string; values?: unknown[] }> = [];
  const pool = {
    async query(text: string, values?: unknown[]) {
      calls.push({ text, values });
      if (text.includes("FROM clusters")) return { rows: [{ id: "cluster-1" }] };
      return { rows: [] };
    }
  };
  const result = await syncLegacyJobRows({
    pool,
    jobs: [{
      id: "97af102d-14fe-4690-8496-424b9622320d",
      type: "reinstall_prepare",
      name: "准备 PXE 重装（手动启动）",
      target_json: '{"expression":"compute001","nodes":["compute001"]}',
      status: "completed",
      progress: "100",
      config_json: '{"command":"nodedeploy","args":["secret-value"]}',
      message: "批量操作已完成。",
      created_by: "admin",
      started_at: "2026-07-12T15:59:23.900Z",
      finished_at: "2026-07-12T15:59:24.094Z",
      created_at: "2026-07-12T15:59:23.862Z",
      updated_at: "2026-07-12T15:59:24.094Z"
    }],
    deploymentStatus: async () => "compute001: completed: rhel-9-x86_64-default"
  });
  assert.deepEqual(result, { scanned: 1, synced: 1, skipped: 0 });
  const write = calls.find((call) => call.text.includes("INSERT INTO jobs"));
  assert.ok(write);
  assert.match(write.text, /ON CONFLICT \(id\) DO UPDATE/);
  assert.equal(write.values?.[5], "completed");
  assert.equal(write.values?.[6], 100);
  assert.doesNotMatch(JSON.stringify(write.values), /secret-value|nodedeploy/);
  assert.match(JSON.stringify(write.values), /安装完成/);
});

test("非法旧任务不会写入 PostgreSQL", async () => {
  let writes = 0;
  const pool = {
    async query(text: string) {
      if (text.includes("FROM clusters")) return { rows: [{ id: "cluster-1" }] };
      writes += 1;
      return { rows: [] };
    }
  };
  const result = await syncLegacyJobRows({ pool, jobs: [{ id: "not-a-uuid", name: "bad" }] });
  assert.deepEqual(result, { scanned: 1, synced: 0, skipped: 1 });
  assert.equal(writes, 0);
});

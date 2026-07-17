import assert from "node:assert/strict";
import test from "node:test";
import { createServiceConfigStore } from "../src/modules/service-configs/repository.js";

test("服务配置仓储创建递增版本且状态为已校验", async () => {
  const calls: Array<{ text: string; values?: unknown[] }> = [];
  const pool = {
    async query(text: string, values?: unknown[]) {
      calls.push({ text, values });
      if (text.includes("INSERT INTO service_config_versions")) return { rows: [{ service_id: "service-1", version: 3, version_status: "validated", config: { servers: ["ntp1"] }, change_summary: "更新 NTP", created_by: "admin", version_created_at: "2026-07-11T00:00:00Z", applied_at: null }] };
      return { rows: [{ service_id: "service-1", key: "ntp", name: "NTP" }] };
    }
  };
  const result = await createServiceConfigStore(pool).createValidatedDraft("ntp", { config: { servers: ["ntp1"] }, changeSummary: "更新 NTP", createdBy: "admin" });
  assert.equal(result?.version, 3);
  assert.equal(result?.status, "validated");
  assert.match(String(calls[0]?.values?.[1]), /ntp1/);
});

test("服务配置仓储读取指定版本并记录应用结果", async () => {
  const calls: Array<{ text: string; values?: unknown[] }> = [];
  const pool = {
    async query(text: string, values?: unknown[]) {
      calls.push({ text, values });
      if (text.includes("SELECT v.id")) return { rows: [{ id: "version-1", service_id: "service-1", key: "ntp", name: "NTP", version: 2, version_status: "validated", config: { servers: ["ntp1"], allowNetworks: [] }, change_summary: "更新 NTP", created_by: "admin", version_created_at: "2026-07-11T00:00:00Z", applied_at: null }] };
      if (text.includes("UPDATE service_config_versions")) return { rows: [{ service_id: "service-1", version: 2, version_status: "applied", config: { servers: ["ntp1"], allowNetworks: [] }, change_summary: "更新 NTP", created_by: "admin", version_created_at: "2026-07-11T00:00:00Z", applied_at: "2026-07-12T00:00:00Z" }] };
      return { rows: [{ service_id: "service-1", key: "ntp", name: "NTP" }] };
    }
  };
  const store = createServiceConfigStore(pool);
  const selected = await store.getVersion("ntp", 2);
  assert.equal(selected?.version, 2);
  const applied = await store.markApplied("ntp", 2, { backup: "/backup/ntp" });
  assert.equal(applied?.status, "applied");
  assert.ok(calls.some((call) => call.text.includes("validation = validation ||")));
});

import assert from "node:assert/strict";
import test from "node:test";
import { createAuditRepository } from "../src/modules/audit/repository.js";

test("审计仓储使用结构化参数写入且不拼接详情", async () => {
  const calls: Array<{ text: string; values?: unknown[] }> = [];
  const store = createAuditRepository({ async query(text, values) { calls.push({ text, values }); return { rows: [] }; } });
  await store.record({ requestId: "req-1", actor: "admin", action: "post:/api/v2/resources/roles", resourceType: "resources", resourceId: "roles", outcome: "success", details: { statusCode: 201 }, ipAddress: "127.0.0.1" });
  assert.equal(calls.length, 1);
  assert.match(calls[0].text, /INSERT INTO audit_events/);
  assert.doesNotMatch(calls[0].text, /admin|127\.0\.0\.1/);
  assert.equal(calls[0].values?.[1], "admin");
});

import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  appendAuditEvent,
  buildSessionCookie,
  hashPassword,
  readAuditEvents,
  verifyPassword
} from "./auth.js";

test("password verifier accepts only the matching scrypt password", () => {
  const encoded = hashPassword("correct-password", "00112233445566778899aabbccddeeff");
  assert.equal(verifyPassword("correct-password", encoded), true);
  assert.equal(verifyPassword("wrong-password", encoded), false);
  assert.equal(encoded.includes("correct-password"), false);
});

test("session cookie is HttpOnly SameSite strict and can be cleared", () => {
  const cookie = buildSessionCookie("token-value", { secure: false, maxAgeSeconds: 3600 });
  assert.match(cookie, /^confluent_ui_session=token-value;/);
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.match(cookie, /Max-Age=3600/);
  assert.match(buildSessionCookie("", { clear: true }), /Max-Age=0/);
});

test("audit log redacts secrets and returns newest events first", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "confluent-ui-audit-"));
  const auditPath = path.join(directory, "audit.jsonl");
  try {
    await appendAuditEvent(auditPath, {
      timestamp: "2026-07-10T00:00:00.000Z",
      actor: "admin",
      action: "login",
      result: "success",
      details: { password: "must-not-leak", node: "node01" }
    });
    await appendAuditEvent(auditPath, {
      timestamp: "2026-07-10T00:01:00.000Z",
      actor: "admin",
      action: "node.define",
      result: "success",
      details: { target: "node01", secret: "must-not-leak" }
    });

    const raw = await readFile(auditPath, "utf8");
    assert.doesNotMatch(raw, /must-not-leak/);
    const events = await readAuditEvents(auditPath, 10);
    assert.equal(events[0].action, "node.define");
    assert.equal(events[1].action, "login");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { appendFile, chmod, mkdir, readFile } from "node:fs/promises";
import path from "node:path";

const PASSWORD_KEY_LENGTH = 64;

export function hashPassword(password, suppliedSalt = "") {
  const salt = suppliedSalt || randomBytes(16).toString("hex");
  const derived = scryptSync(String(password), salt, PASSWORD_KEY_LENGTH).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password, encoded) {
  const [algorithm, salt, expectedHex] = String(encoded || "").split("$");
  if (algorithm !== "scrypt" || !salt || !expectedHex) return false;
  try {
    const actual = scryptSync(String(password), salt, PASSWORD_KEY_LENGTH);
    const expected = Buffer.from(expectedHex, "hex");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function buildSessionCookie(token, options = {}) {
  const maxAgeSeconds = options.clear ? 0 : options.maxAgeSeconds ?? 8 * 60 * 60;
  const attributes = [
    `confluent_ui_session=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${maxAgeSeconds}`
  ];
  if (options.secure) attributes.push("Secure");
  return attributes.join("; ");
}

function redact(value, key = "") {
  if (/pass(word)?|secret|token|authorization|cookie/i.test(key)) return "********";
  if (Array.isArray(value)) return value.map((item) => redact(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([childKey, childValue]) => [childKey, redact(childValue, childKey)]));
  }
  return value;
}

export async function appendAuditEvent(auditPath, event) {
  await mkdir(path.dirname(auditPath), { recursive: true, mode: 0o700 });
  const safeEvent = redact({
    timestamp: event.timestamp || new Date().toISOString(),
    actor: event.actor || "unknown",
    role: event.role || "unknown",
    action: event.action || "unknown",
    target: event.target || "",
    result: event.result || "unknown",
    requestId: event.requestId || "",
    sourceIp: event.sourceIp || "",
    details: event.details || {}
  });
  await appendFile(auditPath, `${JSON.stringify(safeEvent)}\n`, { encoding: "utf8", mode: 0o600, flag: "a" });
  await chmod(auditPath, 0o600);
}

export async function readAuditEvents(auditPath, limit = 100) {
  try {
    const content = await readFile(auditPath, "utf8");
    return content.split(/\r?\n/).filter(Boolean).slice(-Math.max(1, Math.min(Number(limit) || 100, 500))).reverse().map((line) => {
      try {
        return JSON.parse(line);
      } catch {
        return { timestamp: "", actor: "system", action: "audit.parse", result: "failed", details: {} };
      }
    });
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

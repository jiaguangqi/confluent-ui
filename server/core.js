import { createHmac, timingSafeEqual } from "node:crypto";

function base64url(value) {
  return Buffer.from(value).toString("base64url");
}

function signature(value, secret) {
  return createHmac("sha256", secret).update(value).digest("base64url");
}

export function createSessionToken(payload, secret, options = {}) {
  const now = options.now ?? Date.now();
  const ttlMs = options.ttlMs ?? 8 * 60 * 60 * 1000;
  const encoded = base64url(JSON.stringify({ ...payload, iat: now, exp: now + ttlMs }));
  return `${encoded}.${signature(encoded, secret)}`;
}

export function verifySessionToken(token, secret, options = {}) {
  if (!token || !secret || !token.includes(".")) return null;
  const [encoded, suppliedSignature] = token.split(".", 2);
  const expectedSignature = signature(encoded, secret);
  const supplied = Buffer.from(suppliedSignature);
  const expected = Buffer.from(expectedSignature);
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    const now = options.now ?? Date.now();
    if (!Number.isFinite(payload.exp) || payload.exp <= now) return null;
    return payload;
  } catch {
    return null;
  }
}

export function parseCookies(cookieHeader = "") {
  return Object.fromEntries(cookieHeader.split(";").map((part) => part.trim()).filter(Boolean).map((part) => {
    const index = part.indexOf("=");
    const key = index === -1 ? part : part.slice(0, index);
    const rawValue = index === -1 ? "" : part.slice(index + 1);
    try {
      return [key, decodeURIComponent(rawValue)];
    } catch {
      return [key, rawValue];
    }
  }));
}

export function validateCsrf(session, suppliedToken) {
  if (!session?.csrf || !suppliedToken) return false;
  const expected = Buffer.from(String(session.csrf));
  const supplied = Buffer.from(String(suppliedToken));
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

export function sanitizeOutput(text = "") {
  return String(text)
    .replace(/(secret\.[^:\n]+:\s*)[^\n]+/gi, "$1********")
    .replace(/(password[^:\n]*:\s*)[^\n]+/gi, "$1********")
    .trim();
}

export function parseDeploymentStatus(text = "") {
  return String(text).split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const separator = line.indexOf(":");
    const node = separator === -1 ? line : line.slice(0, separator).trim();
    const message = separator === -1 ? "" : line.slice(separator + 1).trim();
    if (/no profile pending or applied/i.test(message)) {
      return { node, state: "none", profile: "", detail: message, progress: 0 };
    }
    const stateMatch = message.match(/^(pending|installing|completed|failed|staged|ready)\s*:\s*([^\s(]+)/i);
    const state = stateMatch?.[1]?.toLowerCase() ?? (/error|failed/i.test(message) ? "failed" : "unknown");
    const profile = stateMatch?.[2] ?? "";
    const progress = state === "completed" ? 100 : state === "installing" ? null : state === "pending" ? 0 : null;
    return { node, state, profile, detail: message, progress };
  });
}

function finding(code, message, detail = "") {
  return { code, message, detail };
}

export function detectProfileRisks({ profileName = "", bootIpxe = "", installConfig = "", repositoryChecks = [] } = {}) {
  const errors = [];
  const warnings = [];
  const combined = `${bootIpxe}\n${installConfig}`;
  const hardcodedAddress = /(?:ip=|--ip=)(?:\d{1,3}\.){3}\d{1,3}/i.test(combined);
  const hardcodedHostname = /--hostname=(?!\{)[a-z0-9_.-]+/i.test(installConfig);
  if (hardcodedAddress || hardcodedHostname) {
    errors.push(finding(
      "HARDCODED_NODE_NETWORK",
      "Profile 写死了节点 IP 或主机名，不能安全用于新节点。",
      [hardcodedAddress ? "检测到固定 IPv4 地址" : "", hardcodedHostname ? "检测到固定主机名" : ""].filter(Boolean).join("，")
    ));
  }
  for (const check of repositoryChecks) {
    if (!check.ok) {
      errors.push(finding("REPOSITORY_UNAVAILABLE", "安装源不可访问。", `${check.url || "未知地址"} 返回 ${check.status || "连接失败"}`));
    }
  }
  if (!/^#!ipxe/m.test(bootIpxe)) {
    errors.push(finding("INVALID_BOOT_IPXE", "boot.ipxe 不是有效的 iPXE 脚本。"));
  }
  if (!/\b(kernel|linux)\b/i.test(bootIpxe) || !/\binitrd\b/i.test(bootIpxe)) {
    errors.push(finding("MISSING_BOOT_ASSETS", "boot.ipxe 没有同时引用内核和 initramfs。"));
  }
  if (!profileName) warnings.push(finding("MISSING_PROFILE_NAME", "Profile 缺少名称。"));
  return { ready: errors.length === 0, errors, warnings };
}

import { createServer, request as httpRequest } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { execFile, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile, readdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { appendAuditEvent, buildSessionCookie, readAuditEvents, verifyPassword } from "./auth.js";
import { createSessionToken, detectProfileRisks, parseCookies, parseDeploymentStatus, sanitizeOutput, validateCsrf, verifySessionToken } from "./core.js";
import { buildDiscoveryAssignPlan, buildNodeWritePlan, buildProfileUrlChecks, validateConfirmedAction } from "./confluent.js";
import { createPlatformDatabase } from "./database.js";
import { createPlatformApi } from "./platform-api.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, "..");
const distDir = path.join(rootDir, "dist");
const confluentBin = process.env.CONFLUENT_BIN || "/opt/confluent/bin";
const docsDir = process.env.CONFLUENT_DOCS_DIR || "/opt/confluent-docs-master";
const osProfileDir = process.env.CONFLUENT_OS_PROFILE_DIR || "/var/lib/confluent/public/os";
const portArgIndex = process.argv.indexOf("--port");
const hostArgIndex = process.argv.indexOf("--host");
const port = Number(process.env.PORT || (portArgIndex >= 0 ? process.argv[portArgIndex + 1] : "") || 4173);
const host = process.env.HOST || (hostArgIndex >= 0 ? process.argv[hostArgIndex + 1] : "") || "0.0.0.0";
const httpsPort = Number(process.env.CONFLUENT_UI_HTTPS_PORT || 4174);
const httpsHost = process.env.CONFLUENT_UI_HTTPS_HOST || host;
const v2ApiPort = Number(process.env.CONFLUENT_UI_V2_API_PORT || 4273);
const tlsCertPath = process.env.CONFLUENT_UI_TLS_CERT || "";
const tlsKeyPath = process.env.CONFLUENT_UI_TLS_KEY || "";
const platformDatabasePath = process.env.CONFLUENT_UI_DB_PATH || path.join(rootDir, "data", "platform.db");
const materializeDir = process.env.CONFLUENT_UI_MATERIALIZE_DIR || path.join(rootDir, "data", "materialize");
const scriptScanPaths = (process.env.CONFLUENT_UI_SCRIPT_SCAN_PATHS || "/opt/confluent-script-library,/install/postscripts")
  .split(",").map((item) => item.trim()).filter(Boolean);

const commandTimeoutMs = Number(process.env.CONFLUENT_COMMAND_TIMEOUT_MS || 8000);
const hardwareTimeoutMs = Number(process.env.CONFLUENT_HARDWARE_TIMEOUT_MS || 3000);
const nodeRange = process.env.CONFLUENT_NODE_RANGE || "everything";
const confluentHttpUrl = process.env.CONFLUENT_HTTP_URL || "http://127.0.0.1:4005";
const confluentHttpUser = process.env.CONFLUENT_HTTP_USER || "";
const confluentHttpPassword = process.env.CONFLUENT_HTTP_PASSWORD || "";
const uiAdminUser = process.env.CONFLUENT_UI_ADMIN_USER || "admin";
const uiPasswordHash = process.env.CONFLUENT_UI_PASSWORD_HASH || "";
const uiSessionSecret = process.env.CONFLUENT_UI_SESSION_SECRET || "";
const uiSessionTtlMs = Number(process.env.CONFLUENT_UI_SESSION_TTL_MS || 8 * 60 * 60 * 1000);
const uiAuditPath = process.env.CONFLUENT_UI_AUDIT_PATH || path.join(rootDir, "data", "audit.jsonl");
const secureCookies = process.env.CONFLUENT_UI_SECURE_COOKIES === "true";
const defaultNtpServers = process.env.CONFLUENT_DEFAULT_NTP_SERVERS || "ntp.example.com";
const adminSocket = process.env.CONFLUENT_UI_ADMIN_SOCKET || "/run/confluent-ui-admin.sock";
const nodeLogDir = process.env.CONFLUENT_UI_NODE_LOG_DIR || "/var/log/confluent-nodes";
const loginAttempts = new Map();

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".json": "application/json; charset=utf-8",
  ".ico": "image/x-icon"
};

const commandMap = [
  ["dashboard", "nodelist, nodegrouplist, osdeploy list, nodediscover list, nodepower status", "只读聚合"],
  ["nodes", "nodelist, nodeattrib", "节点清单和基础属性可读"],
  ["attributes", "nodeattrib, nodegroupattrib", "可读；写入需二次确认和审计"],
  ["groups", "nodegrouplist, nodegroupattrib", "分组和继承信息可读"],
  ["profiles", "osdeploy list, /var/lib/confluent/public/os", "Profile 清单和文件存在性可读"],
  ["deploy", "nodedeploy", "危险操作，当前代理不直接执行"],
  ["power", "nodepower status/on/off/reset", "status 只读；开关机/重启需审批"],
  ["firmware", "nodefirmware list/updatestatus/update", "list/updatestatus 只读；update 禁用"],
  ["health", "nodehealth, nodesensors, nodeinventory", "依赖 BMC，当前环境可能超时"],
  ["api", "Confluent REST API /nodes/ /nodegroups/ /deployment/", "HTTP API 需要配置服务端认证凭据"],
  ["backup", "confluentdbutil dump", "只建议在受控任务中执行 dump；restore 禁用"]
];

function jsonResponse(res, statusCode, payload, headers = {}) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...headers
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        reject(new Error("请求体过大"));
        req.destroy();
      }
    });
    req.on("end", () => {
      if (!body.trim()) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error("请求体不是有效 JSON"));
      }
    });
    req.on("error", reject);
  });
}

function notFound(res) {
  jsonResponse(res, 404, { success: false, message: "接口不存在", code: "NOT_FOUND" });
}

function proxyV2Api(req, res) {
  return new Promise((resolve) => {
    const upstream = httpRequest({
      host: "127.0.0.1",
      port: v2ApiPort,
      path: req.url,
      method: req.method,
      headers: { ...req.headers, host: `127.0.0.1:${v2ApiPort}`, "x-forwarded-proto": req.socket.encrypted ? "https" : "http" },
      timeout: String(req.url || "").startsWith("/api/v2/resources/node-status") ? 45_000 : 30_000
    }, (upstreamResponse) => {
      res.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
      upstreamResponse.pipe(res);
      upstreamResponse.on("end", resolve);
    });
    upstream.on("timeout", () => upstream.destroy(new Error("V2 API 请求超时")));
    upstream.on("error", () => {
      if (!res.headersSent) jsonResponse(res, 502, { success: false, message: "平台 V2 服务暂时不可用。", code: "V2_API_UNAVAILABLE" });
      else res.destroy();
      resolve();
    });
    req.pipe(upstream);
  });
}

function run(command, args = [], options = {}) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    execFile(command, args, {
      timeout: options.timeout ?? commandTimeoutMs,
      maxBuffer: 1024 * 1024,
      env: {
        ...process.env,
        LANG: "C.UTF-8",
        LC_ALL: "C.UTF-8",
        ...(confluentHttpUser && confluentHttpPassword ? {
          CONFLUENT_USER: confluentHttpUser,
          CONFLUENT_PASSPHRASE: confluentHttpPassword
        } : {})
      }
    }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        code: error?.code ?? 0,
        signal: error?.signal ?? "",
        timedOut: Boolean(error?.killed || error?.signal === "SIGTERM"),
        command: [command, ...args].join(" "),
        stdout: sanitize(stdout),
        stderr: sanitize(stderr),
        durationMs: Date.now() - startedAt
      });
    });
  });
}

function cli(name, args = [], options = {}) {
  return run(path.join(confluentBin, name), args, options);
}

function runAdminAction(action, target = "") {
  return new Promise((resolve) => {
    const body = JSON.stringify({ action, target });
    const request = httpRequest({
      socketPath: adminSocket,
      path: "/execute",
      method: "POST",
      headers: { "content-type": "application/json", "content-length": Buffer.byteLength(body) },
      timeout: 16000
    }, (response) => {
      let output = "";
      response.on("data", (chunk) => { output += chunk; });
      response.on("end", () => {
        try {
          const data = JSON.parse(output || "{}");
          resolve({ ok: response.statusCode === 200 && data.success, stdout: output, stderr: data.message || "", data });
        } catch {
          resolve({ ok: false, stdout: "", stderr: "管理助手返回格式不正确。", data: {} });
        }
      });
    });
    request.on("timeout", () => request.destroy(new Error("管理助手执行超时。")));
    request.on("error", (error) => resolve({ ok: false, stdout: "", stderr: error.message, data: {} }));
    request.end(body);
  });
}

function writeSecretAttribute(nodeName, attribute, value) {
  return new Promise((resolve) => {
    const startedAt = Date.now();
    const child = spawn(path.join(confluentBin, "nodeattrib"), [nodeName, "-p", attribute], {
      env: { ...process.env, LANG: "C.UTF-8", LC_ALL: "C.UTF-8" },
      stdio: ["pipe", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const timer = setTimeout(() => child.kill("SIGTERM"), commandTimeoutMs);
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", (error) => {
      clearTimeout(timer);
      finish({ ok: false, stdout: "", stderr: sanitize(error.message), durationMs: Date.now() - startedAt });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      finish({ ok: code === 0, stdout: sanitize(stdout), stderr: sanitize(stderr), durationMs: Date.now() - startedAt });
    });
    child.stdin.end(`${value}\n${value}\n`);
  });
}

const sanitize = sanitizeOutput;

function requestIp(req) {
  return String(req.socket?.remoteAddress || "unknown");
}

function getSession(req) {
  if (!uiSessionSecret) return null;
  const cookies = parseCookies(req.headers.cookie || "");
  return verifySessionToken(cookies.confluent_ui_session, uiSessionSecret);
}

function loginBlocked(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || entry.resetAt <= now) {
    loginAttempts.delete(ip);
    return false;
  }
  return entry.count >= 5;
}

function recordLoginFailure(ip) {
  const now = Date.now();
  const entry = loginAttempts.get(ip);
  loginAttempts.set(ip, !entry || entry.resetAt <= now
    ? { count: 1, resetAt: now + 10 * 60 * 1000 }
    : { ...entry, count: entry.count + 1 });
}

async function audit(req, session, requestId, event) {
  await appendAuditEvent(uiAuditPath, {
    ...event,
    actor: session?.user || event.actor || "anonymous",
    role: session?.role || "unknown",
    requestId,
    sourceIp: requestIp(req)
  });
}

async function handleAuth(req, res, pathname, requestId) {
  if (pathname === "/api/auth/session" && req.method === "GET") {
    const session = getSession(req);
    jsonResponse(res, 200, session
      ? { success: true, authenticated: true, user: session.user, role: session.role, csrfToken: session.csrf }
      : { success: true, authenticated: false, configured: Boolean(uiPasswordHash && uiSessionSecret) });
    return;
  }

  if (pathname === "/api/auth/login" && req.method === "POST") {
    const ip = requestIp(req);
    if (!uiPasswordHash || uiSessionSecret.length < 32) {
      jsonResponse(res, 503, { success: false, message: "Web UI 管理员认证尚未配置。", code: "AUTH_NOT_CONFIGURED" });
      return;
    }
    if (loginBlocked(ip)) {
      jsonResponse(res, 429, { success: false, message: "登录失败次数过多，请十分钟后重试。", code: "LOGIN_RATE_LIMITED" });
      return;
    }
    const body = await readJsonBody(req);
    const account = String(body.account || "").trim();
    const valid = account === uiAdminUser && verifyPassword(String(body.password || ""), uiPasswordHash);
    if (!valid) {
      recordLoginFailure(ip);
      await audit(req, null, requestId, { actor: account || "anonymous", action: "auth.login", result: "failed" });
      jsonResponse(res, 401, { success: false, message: "用户名或密码不正确。", code: "INVALID_CREDENTIALS" });
      return;
    }
    loginAttempts.delete(ip);
    const csrf = randomBytes(24).toString("base64url");
    const token = createSessionToken({ user: account, role: "Administrator", csrf }, uiSessionSecret, { ttlMs: uiSessionTtlMs });
    await audit(req, { user: account, role: "Administrator" }, requestId, { action: "auth.login", result: "success" });
    jsonResponse(res, 200, { success: true, authenticated: true, user: account, role: "Administrator", csrfToken: csrf }, {
      "set-cookie": buildSessionCookie(token, { secure: secureCookies || Boolean(req.socket.encrypted), maxAgeSeconds: Math.floor(uiSessionTtlMs / 1000) })
    });
    return;
  }

  if (pathname === "/api/auth/logout" && req.method === "POST") {
    const session = getSession(req);
    if (session && !validateCsrf(session, req.headers["x-csrf-token"])) {
      jsonResponse(res, 403, { success: false, message: "安全校验失败，请刷新页面后重试。", code: "CSRF_INVALID" });
      return;
    }
    if (session) await audit(req, session, requestId, { action: "auth.logout", result: "success" });
    jsonResponse(res, 200, { success: true, message: "已退出登录。" }, {
      "set-cookie": buildSessionCookie("", { secure: secureCookies || Boolean(req.socket.encrypted), clear: true })
    });
    return;
  }

  notFound(res);
}

async function probeConfluentHttpApi() {
  if (!confluentHttpUser || !confluentHttpPassword) {
    return {
      http: "未配置",
      httpEndpoint: confluentHttpUrl,
      httpAuthenticated: false,
      httpDetail: "尚未配置 CONFLUENT_HTTP_USER / CONFLUENT_HTTP_PASSWORD，当前仅使用 CLI 只读代理。"
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const auth = Buffer.from(`${confluentHttpUser}:${confluentHttpPassword}`).toString("base64");
    const checks = await Promise.all(["/version", "/nodes/", "/nodegroups/", "/deployment/"].map(async (apiPath) => {
      const response = await fetch(`${confluentHttpUrl}${apiPath}`, {
        headers: {
          Accept: "application/json",
          Authorization: `Basic ${auth}`
        },
        signal: controller.signal
      });
      return { path: apiPath, status: response.status, ok: response.ok };
    }));
    const failed = checks.filter((item) => !item.ok);
    return {
      http: failed.length ? "部分可用" : "已认证可用",
      httpEndpoint: confluentHttpUrl,
      httpAuthenticated: failed.length === 0,
      httpUser: confluentHttpUser,
      httpRole: "Operator",
      httpChecks: checks,
      httpDetail: failed.length
        ? `HTTP API 已认证，但以下只读资源不可用：${failed.map((item) => `${item.path}=${item.status}`).join("，")}。`
        : "HTTP Basic 认证已通过，/version、/nodes/、/nodegroups/、/deployment/ 只读资源可访问。"
    };
  } catch (error) {
    return {
      http: "认证失败",
      httpEndpoint: confluentHttpUrl,
      httpAuthenticated: false,
      httpUser: confluentHttpUser,
      httpDetail: error instanceof Error ? `HTTP API 探测失败：${error.message}` : "HTTP API 探测失败。"
    };
  } finally {
    clearTimeout(timer);
  }
}

function nonEmptyLines(text = "") {
  return text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
}

function parseNodeList(text = "") {
  return nonEmptyLines(text).filter((line) => !line.startsWith("Error:"));
}

function parseOsProfiles(text = "") {
  const lines = nonEmptyLines(text);
  const profiles = [];
  let inProfiles = false;
  for (const line of lines) {
    if (/^Profiles:/i.test(line)) {
      inProfiles = true;
      continue;
    }
    if (/^[A-Za-z][\w -]*:/i.test(line)) {
      inProfiles = false;
      continue;
    }
    if (!inProfiles) continue;
    const profile = line.replace(/^-\s*/, "").trim();
    if (profile) profiles.push(profile);
  }
  return profiles;
}

function parseAttributes(nodeName, text = "") {
  const result = {};
  for (const line of nonEmptyLines(text)) {
    const prefix = `${nodeName}:`;
    const normalized = line.startsWith(prefix) ? line.slice(prefix.length).trim() : line;
    const index = normalized.indexOf(":");
    if (index === -1) continue;
    const key = normalized.slice(0, index).trim();
    const value = normalized.slice(index + 1).trim();
    if (!key.startsWith("secret.")) result[key] = value;
  }
  return result;
}

function inferRole(name) {
  const value = name.toLowerCase();
  if (value.includes("oss") || value.includes("storage")) return "Storage";
  if (value.includes("mgmt") || value.includes("management")) return "Management";
  if (value.includes("login")) return "Login";
  if (value.includes("gpu")) return "GPU";
  return "Compute";
}

function toNodeRecord(name, attrs, hardwareRows) {
  const hardware = hardwareRows.find((row) => row.node === name);
  const status = hardware?.state === "on" ? "在线" : hardware?.state === "off" ? "离线" : hardware?.error ? "警告" : "警告";
  return {
    name,
    status,
    ip: attrs["net.ipv4_address"] || attrs["net.ipv4_address.0"] || "未配置",
    role: inferRole(name),
    model: attrs["info.model"] || attrs["hardware.model"] || "Confluent 节点",
    location: [attrs["location.rack"], attrs["location.u"]].filter(Boolean).join("-") || attrs["location.room"] || "未配置",
    bmc: attrs["hardwaremanagement.manager"] || "未配置",
    profile: attrs["deployment.pendingprofile"] || "未设置",
    mac: attrs["net.hwaddr"] || attrs["net.hwaddr.0"] || "",
    groups: attrs.groups || "",
    backendNote: hardware?.message || "来自 nodeattrib"
  };
}

function parsePowerStatus(text = "") {
  return nonEmptyLines(text).map((line) => {
    const [nodePart, ...rest] = line.split(":");
    const message = rest.join(":").trim();
    const lower = message.toLowerCase();
    return {
      node: nodePart.trim(),
      state: lower.includes("on") ? "on" : lower.includes("off") ? "off" : "unknown",
      error: /error|timeout|failed/i.test(message),
      message: message || line
    };
  }).filter((row) => row.node);
}

function normalizeNodeInput(input = {}) {
  return {
    nodeName: String(input.nodeName || "").trim(),
    mac: String(input.mac || "").trim().toLowerCase(),
    ip: String(input.ip || "").trim(),
    gateway: String(input.gateway || "").trim(),
    profile: String(input.profile || "").trim(),
    groups: String(input.groups || "vmware").split(",").map((item) => item.trim()).filter(Boolean),
    netMethod: String(input.netMethod || "static").trim(),
    hostname: String(input.hostname || input.nodeName || "").trim(),
    ntpServers: String(input.ntpServers || defaultNtpServers).trim(),
    sshTrustNodes: String(input.sshTrustNodes || "everything").trim(),
    rootPassword: String(input.rootPassword || ""),
    rootPasswordConfirm: String(input.rootPasswordConfirm || ""),
    bmcAddress: String(input.bmcAddress || "").trim(),
    bmcMethod: String(input.bmcMethod || "").trim(),
    bmcPrivilege: String(input.bmcPrivilege || "operator").trim().toLowerCase(),
    bmcUser: String(input.bmcUser || ""),
    bmcPassword: String(input.bmcPassword || ""),
    hasRootPassword: Boolean(input.rootPassword),
    hasBmcUser: Boolean(input.bmcUser),
    hasBmcPassword: Boolean(input.bmcPassword),
    allowUpdate: Boolean(input.allowUpdate),
    execute: Boolean(input.execute),
    confirmText: String(input.confirmText || "").trim()
  };
}

function publicNodeInput(input) {
  const { rootPassword, rootPasswordConfirm, bmcUser, bmcPassword, ...safe } = input;
  return safe;
}

async function getFirmwareStatus() {
  const [listResult, updateStatusResult] = await Promise.all([
    cli("nodefirmware", [nodeRange, "list"], { timeout: hardwareTimeoutMs }),
    cli("nodefirmware", [nodeRange, "updatestatus"], { timeout: hardwareTimeoutMs })
  ]);
  const toStatus = (result) => result.ok ? "正常" : result.timedOut ? "超时" : "不可用";
  const rows = [
    {
      name: "固件清单读取",
      type: "只读命令",
      status: toStatus(listResult),
      updatedAt: `${listResult.durationMs} ms`,
      command: listResult.command,
      purpose: "读取 Confluent 当前可见的节点固件目录或固件版本信息。",
      risk: "只读",
      stdout: listResult.stdout,
      stderr: listResult.stderr
    },
    {
      name: "固件更新状态",
      type: "只读命令",
      status: toStatus(updateStatusResult),
      updatedAt: `${updateStatusResult.durationMs} ms`,
      command: updateStatusResult.command,
      purpose: "读取正在进行或最近一次固件更新任务的状态。",
      risk: "只读",
      stdout: updateStatusResult.stdout,
      stderr: updateStatusResult.stderr
    },
    {
      name: "固件升级执行",
      type: "高风险操作",
      status: "已禁用",
      updatedAt: "需要人工审批",
      command: `${path.join(confluentBin, "nodefirmware")} <noderange> update`,
      purpose: "真实固件升级会改写 BMC/BIOS/适配器固件，需要维护窗口、回滚方案和审计。",
      risk: "危险"
    }
  ];
  return {
    success: true,
    available: listResult.ok || updateStatusResult.ok,
    message: listResult.ok || updateStatusResult.ok ? "固件只读接口已返回" : "当前环境无法读取固件信息，虚拟机或无 BMC 场景通常会不可用。",
    generatedAt: new Date().toISOString(),
    commands: {
      list: listResult.command,
      updatestatus: updateStatusResult.command,
      update: `${path.join(confluentBin, "nodefirmware")} <noderange> update`
    },
    rows
  };
}

function validateNodeInput(input, overview) {
  const errors = [];
  const warnings = [];
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,62}$/.test(input.nodeName)) {
    errors.push("节点名称只能包含字母、数字、点、下划线和短横线，并且长度为 2-63。");
  }
  if (!/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(input.mac)) {
    errors.push("MAC 地址格式应为 02:00:00:aa:bb:cc。");
  }
  if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(input.ip) || input.ip.split(".").some((item) => Number(item) > 255)) {
    errors.push("IPv4 地址格式不正确。");
  }
  if (input.gateway && (!/^(\d{1,3}\.){3}\d{1,3}$/.test(input.gateway) || input.gateway.split(".").some((item) => Number(item) > 255))) {
    errors.push("网关 IPv4 地址格式不正确。");
  }
  if (!overview.profiles.includes(input.profile)) {
    errors.push(`Profile ${input.profile || "未填写"} 不存在，请使用 osdeploy list 中已有 Profile。`);
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,253}$/.test(input.hostname)) {
    errors.push("主机名格式不正确。");
  }
  if (!input.ntpServers || !input.ntpServers.split(",").every((item) => /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,253}$/.test(item.trim()))) {
    errors.push("NTP 服务器格式不正确，多个地址请使用英文逗号分隔。");
  }
  if (!/^[a-zA-Z0-9_,.\[\]-]{1,127}$/.test(input.sshTrustNodes)) {
    errors.push("SSH 信任节点范围格式不正确。");
  }
  if (input.rootPassword.length < 12) {
    errors.push("root 密码至少需要 12 位，且只会通过 Confluent 受保护属性写入。");
  } else if (input.rootPassword !== input.rootPasswordConfirm) {
    errors.push("两次输入的 root 密码不一致。");
  }
  const hasAnyBmc = Boolean(input.bmcAddress || input.bmcMethod || input.bmcUser || input.bmcPassword);
  if (hasAnyBmc && !(input.bmcAddress && input.bmcMethod && input.bmcUser && input.bmcPassword)) {
    errors.push("配置 BMC 时必须同时填写管理地址、协议、用户名和密码。");
  }
  if (input.bmcMethod && !["redfish", "ipmi"].includes(input.bmcMethod)) {
    errors.push("BMC 协议仅支持 redfish 或 ipmi。");
  }
  if (!["user", "operator", "administrator"].includes(input.bmcPrivilege)) {
    errors.push("BMC 权限只能是 user、operator 或 administrator。");
  }
  const existing = overview.nodes.find((node) => node.name === input.nodeName);
  if (existing && !input.allowUpdate) {
    errors.push(`节点 ${input.nodeName} 已存在。如需更新测试节点，请勾选允许覆盖。`);
  }
  if (existing && input.allowUpdate) {
    warnings.push(`节点 ${input.nodeName} 已存在，将更新节点属性而不是新建。`);
  }
  if (!input.groups.length) warnings.push("未设置分组，建议至少加入 vmware 或 test 分组。");
  if (!input.gateway) warnings.push("未设置网关。若 Profile 安装阶段需要跨网段访问，可能失败。");
  warnings.push("虚拟机环境通常没有 BMC，PXE 准备后需要手动启动 VM 并选择网络启动。");
  return { errors, warnings, existing };
}

function buildVmPxeCommands(input, options = {}) {
  const nodeWrite = buildNodeWritePlan(input, options);
  return {
    define: [nodeWrite.command, ...nodeWrite.args],
    prepareDeploy: ["nodedeploy", "-n", "-p", input.nodeName, input.profile],
    attrs: nodeWrite.attrs,
    nodeWrite
  };
}

async function getProfileFiles(profiles) {
  return Promise.all(profiles.map(async (profile) => {
    const base = path.join(osProfileDir, profile);
    const files = {
      profileYaml: path.join(base, "profile.yaml"),
      distribution: path.join(base, "distribution.txt"),
      bootIpxe: path.join(base, "boot.ipxe")
    };
    const checks = await Promise.all(Object.entries(files).map(async ([key, file]) => {
      try {
        const info = await stat(file);
        return [key, info.isFile()];
      } catch {
        return [key, false];
      }
    }));
    return { profile, files, checks: Object.fromEntries(checks) };
  }));
}

async function readTextIfPresent(file) {
  try {
    return await readFile(file, "utf8");
  } catch {
    return "";
  }
}

function requireProfileName(value) {
  const profile = String(value || "").trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,126}$/.test(profile)) throw new Error("Profile 名称格式不正确。");
  return profile;
}

async function getProfileBaseline(profileName) {
  const profile = requireProfileName(profileName);
  const base = path.join(osProfileDir, profile);
  const syncfilesPath = path.join(base, "syncfiles");
  const firstbootPath = path.join(base, "scripts", "firstboot.custom");
  const [syncfiles, firstbootCustom, receiverConfig, rsyslogState] = await Promise.all([
    readTextIfPresent(syncfilesPath),
    readTextIfPresent(firstbootPath),
    readTextIfPresent("/etc/rsyslog.d/10-confluent-ui-receiver.conf"),
    run("/usr/bin/systemctl", ["is-active", "rsyslog.service"], { timeout: 3000 })
  ]);
  const checks = [
    { key: "hostsSync", label: "同步 /etc/hosts", ready: /BEGIN CONFLUENT-UI HOSTS-SYNC[\s\S]*\/etc\/hosts/.test(syncfiles), detail: syncfilesPath },
    { key: "rsyslogClient", label: "节点日志转发", ready: /BEGIN CONFLUENT-UI NODE-BASELINE[\s\S]*60-confluent-manager\.conf/.test(firstbootCustom), detail: firstbootPath },
    { key: "chrony", label: "NTP 启用与校时", ready: /BEGIN CONFLUENT-UI NODE-BASELINE[\s\S]*chronyc makestep/.test(firstbootCustom), detail: "实际 NTP 地址由节点 ntp.servers 属性提供" },
    { key: "rsyslogServer", label: "管理节点日志接收", ready: /input\(type="imtcp" port="514"/.test(receiverConfig) && rsyslogState.stdout === "active", detail: "/var/log/confluent-nodes/<hostname>/" }
  ];
  return { profile, ready: checks.every((item) => item.ready), checks, paths: { syncfiles: syncfilesPath, firstbootCustom: firstbootPath } };
}

async function applyProfileBaseline(profileName) {
  const profile = requireProfileName(profileName);
  const base = path.join(osProfileDir, profile);
  const info = await stat(base).catch(() => null);
  if (!info?.isDirectory()) throw new Error(`Profile ${profile} 不存在。`);
  const result = await runAdminAction("baseline", profile);
  if (!result.ok) throw new Error(result.stderr || "受限管理助手执行失败。");
  return { ...(await getProfileBaseline(profile)), backup: result.data.backup };
}

async function findInstallConfig(base) {
  const directories = [base, path.join(base, "cfg")];
  for (const directory of directories) {
    try {
      const entries = await readdir(directory, { withFileTypes: true });
      const candidate = entries.find((entry) => entry.isFile() && /(\.ks$|kickstart|autoinstall|autoyast)/i.test(entry.name));
      if (candidate) return path.join(directory, candidate.name);
    } catch {
      // A profile may legitimately omit a scripted install file, for example diskless profiles.
    }
  }
  return "";
}

async function checkUrl(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6000);
  try {
    const response = await fetch(url, { method: "HEAD", redirect: "follow", signal: controller.signal });
    return { url, ok: response.ok, status: response.status };
  } catch (error) {
    return { url, ok: false, status: 0, message: error instanceof Error ? error.message : "连接失败" };
  } finally {
    clearTimeout(timer);
  }
}

async function getProfileDiagnostics(profiles) {
  return Promise.all(profiles.map(async (profile) => {
    const base = path.join(osProfileDir, profile);
    const files = {
      profileYaml: path.join(base, "profile.yaml"),
      distribution: path.join(base, "distribution.txt"),
      bootIpxe: path.join(base, "boot.ipxe")
    };
    const installConfigPath = await findInstallConfig(base);
    const [profileYaml, bootIpxe, installConfig] = await Promise.all([
      readTextIfPresent(files.profileYaml),
      readTextIfPresent(files.bootIpxe),
      installConfigPath ? readTextIfPresent(installConfigPath) : Promise.resolve("")
    ]);
    const fileChecks = {
      profileYaml: Boolean(profileYaml),
      distribution: Boolean(await readTextIfPresent(files.distribution)),
      bootIpxe: Boolean(bootIpxe),
      installConfig: Boolean(installConfigPath)
    };
    const urls = buildProfileUrlChecks({ bootIpxe, installConfig }).slice(0, 8);
    const repositoryChecks = await Promise.all(urls.map(checkUrl));
    const risks = detectProfileRisks({ profileName: profile, bootIpxe, installConfig, repositoryChecks });
    if (!fileChecks.profileYaml) risks.errors.push({ code: "MISSING_PROFILE_YAML", message: "缺少 profile.yaml。", detail: files.profileYaml });
    if (!fileChecks.bootIpxe) risks.errors.push({ code: "MISSING_BOOT_IPXE", message: "缺少 boot.ipxe。", detail: files.bootIpxe });
    if (!fileChecks.installConfig && /install|rhel|rocky|alma|ubuntu|sles/i.test(`${profile}\n${profileYaml}`)) {
      risks.warnings.push({ code: "INSTALL_CONFIG_NOT_FOUND", message: "未在 Profile 根目录或 cfg 目录识别到自动安装配置。", detail: base });
    }
    return {
      profile,
      ready: risks.errors.length === 0,
      files: { ...files, installConfig: installConfigPath },
      checks: fileChecks,
      repositoryChecks,
      errors: risks.errors,
      warnings: risks.warnings
    };
  }));
}

async function getDeploymentStatus(target = nodeRange) {
  const result = await cli("nodedeploy", [target], { timeout: commandTimeoutMs });
  return {
    success: result.ok,
    target,
    rows: parseDeploymentStatus(result.stdout || result.stderr),
    command: result.command,
    message: result.ok ? "已读取真实部署状态。" : "部署状态读取失败。",
    stderr: result.stderr
  };
}

async function buildPxePreflight() {
  const overview = await getOverview();
  const [confluentService, httpdService, tftpService] = await Promise.all([
    run("/usr/bin/systemctl", ["is-active", "confluent.service"], { timeout: 3000 }),
    run("/usr/bin/systemctl", ["is-active", "httpd.service"], { timeout: 3000 }),
    run("/usr/bin/systemctl", ["is-active", "tftp.socket"], { timeout: 3000 })
  ]);
  const profileFiles = await getProfileDiagnostics(overview.profiles || []);
  const readyProfiles = profileFiles.filter((item) => item.ready).map((item) => item.profile);
  const checks = [
    {
      key: "cli",
      label: "Confluent CLI",
      status: overview.available ? "通过" : "失败",
      detail: overview.available ? `${confluentBin} 可用` : "未找到 Confluent CLI"
    },
    {
      key: "service",
      label: "confluent.service",
      status: confluentService.stdout === "active" ? "通过" : "失败",
      detail: confluentService.stdout || confluentService.stderr || "未运行"
    },
    {
      key: "http",
      label: "HTTP/PXE 文件服务",
      status: httpdService.stdout === "active" ? "通过" : "警告",
      detail: httpdService.stdout || httpdService.stderr || "httpd 未运行"
    },
    {
      key: "tftp",
      label: "TFTP/PXE 启动服务",
      status: tftpService.stdout === "active" ? "通过" : "失败",
      detail: tftpService.stdout || tftpService.stderr || "tftp.socket 未运行"
    },
    {
      key: "profiles",
      label: "OS Profile",
      status: readyProfiles.length ? "通过" : "失败",
      detail: profileFiles.length
        ? profileFiles.map((item) => `${item.profile}: ${item.ready ? "可部署" : item.errors.map((error) => error.message).join("；")}`).join("；")
        : "没有可用 Profile"
    },
    {
      key: "hardware",
      label: "虚拟机无 BMC",
      status: "提示",
      detail: "明天测试 VM 时应使用 prepare-only PXE 准备，并手动让虚拟机从网络启动。"
    },
    {
      key: "firmware-pxe",
      label: "UEFI PXE 引导策略",
      status: "通过",
      detail: "VM 节点定义会自动设置 deployment.useinsecureprotocols=firmware，仅允许固件引导阶段使用 PXE/TFTP。"
    }
  ];
  return {
    success: true,
    generatedAt: new Date().toISOString(),
    ready: overview.available && confluentService.stdout === "active" && httpdService.stdout === "active" && tftpService.stdout === "active" && readyProfiles.length > 0,
    profiles: overview.profiles,
    readyProfiles,
    nodes: overview.nodes.map((node) => ({ name: node.name, ip: node.ip, mac: "", profile: node.profile })),
    profileFiles,
    checks,
    recommendedTemplate: {
      nodeName: "example-node-001",
      mac: "02:00:00:00:00:00",
      ip: "",
      gateway: "",
      groups: "vmware,test",
      profile: readyProfiles[0] || "",
      ntpServers: defaultNtpServers,
      sshTrustNodes: "everything"
    },
    requiredFields: ["nodeName", "mac", "ip", "gateway", "profile", "hostname", "ntpServers", "rootPassword"],
    commands: {
      define: "nodedefine <node> groups=vmware,test,everything deployment.pendingprofile=<profile> deployment.useinsecureprotocols=firmware net.bootable=True net.hwaddr=<mac> net.ipv4_address=<ip> net.ipv4_method=static net.ipv4_gateway=<gateway>",
      prepareDeploy: "nodedeploy -n -p <node> <profile>"
    }
  };
}

async function collectOverview() {
  const cliAvailable = existsSync(path.join(confluentBin, "nodelist"));
  const httpApi = await probeConfluentHttpApi();
  if (!cliAvailable) {
    return {
      success: true,
      available: false,
      source: "unavailable",
      generatedAt: new Date().toISOString(),
      message: `未找到 Confluent CLI：${confluentBin}`,
      nodes: [],
      groups: [],
      profiles: [],
      discovery: { count: 0, rows: [], raw: "" },
      hardware: { available: false, message: "Confluent CLI 不可用", rows: [] },
      api: { ...httpApi, cli: "不可用", pythonClient: "未使用" },
      warnings: ["当前无法读取 Confluent CLI，页面不会展示模拟节点；请检查服务端安装路径和运行权限。"],
      commandMap
    };
  }

  const [rpmResult, nodeListResult, groupListResult, profilesResult, discoveryResult, powerResult] = await Promise.all([
    run("/usr/bin/rpm", ["-qa"], { timeout: 4000 }),
    cli("nodelist", [nodeRange], { timeout: 6000 }),
    cli("nodegrouplist", [], { timeout: 6000 }),
    cli("osdeploy", ["list"], { timeout: 6000 }),
    cli("nodediscover", ["list"], { timeout: 6000 }),
    cli("nodepower", [nodeRange, "status"], { timeout: hardwareTimeoutMs })
  ]);

  const names = parseNodeList(nodeListResult.stdout);
  const hardwareRows = parsePowerStatus(powerResult.stdout || powerResult.stderr);
  const attrResults = await Promise.all(names.map(async (name) => {
    const result = await cli("nodeattrib", [name], { timeout: 5000 });
    return [name, parseAttributes(name, result.stdout), result];
  }));
  const attrByNode = Object.fromEntries(attrResults.map(([name, attrs]) => [name, attrs]));
  const nodes = names.map((name) => toNodeRecord(name, attrByNode[name] || {}, hardwareRows));

  const groupNames = parseNodeList(groupListResult.stdout);
  const groupResults = await Promise.all(groupNames.map(async (name) => {
    const result = await cli("nodegroupattrib", [name], { timeout: 5000 });
    const attrs = parseAttributes(name, result.stdout);
    return {
      name,
      nodes: attrs.nodes ? attrs.nodes.split(",").map((item) => item.trim()).filter(Boolean) : [],
      attributes: attrs,
      raw: result.stdout
    };
  }));

  const rpmLines = nonEmptyLines(rpmResult.stdout).filter((line) => /confluent/i.test(line)).sort();
  const discoveryRows = nonEmptyLines(discoveryResult.stdout).filter((line) => !/^Node|^----/.test(line));
  const profiles = parseOsProfiles(profilesResult.stdout);

  return {
    success: true,
    available: true,
    source: "confluent-cli",
    generatedAt: new Date().toISOString(),
    version: rpmLines.find((line) => line.startsWith("confluent_server")) || rpmLines[0] || "未知",
    rpmPackages: rpmLines,
    nodes,
    groups: groupResults,
    profiles,
    discovery: {
      count: discoveryRows.length,
      rows: discoveryRows,
      raw: discoveryResult.stdout
    },
    hardware: {
      available: powerResult.ok && hardwareRows.some((row) => !row.error),
      timedOut: powerResult.timedOut || /timeout/i.test(powerResult.stdout + powerResult.stderr),
      message: powerResult.ok ? "nodepower status 已返回" : "nodepower status 执行失败或超时",
      rows: hardwareRows,
      raw: powerResult.stdout || powerResult.stderr
    },
    api: {
      ...httpApi,
      cli: "可用",
      pythonClient: "当前系统 Python 缺少 _ctypes，未作为代理通道使用"
    },
    paths: {
      confluentBin,
      docsDir,
      osProfileDir
    },
    warnings: [
      powerResult.ok ? "" : "BMC/硬件状态命令当前不可用，电源、健康、固件和传感器页面不能展示为正常。",
      httpApi.httpAuthenticated ? "Confluent HTTP API 已通过服务账号认证；当前 UI 仍只开放只读状态探测，危险操作继续走权限、确认和审计流程。" : httpApi.httpDetail
    ].filter(Boolean),
    commandMap
  };
}

let overviewCache = { expiresAt: 0, value: null };

async function getOverview() {
  if (overviewCache.value && overviewCache.expiresAt > Date.now()) return overviewCache.value;
  const overview = await collectOverview();
  overviewCache = { value: overview, expiresAt: Date.now() + 5000 };
  return overview;
}

async function configurePlannedNodeIdentity(rawInput = {}) {
  const input = normalizeNodeInput({
    nodeName: rawInput.hostname,
    hostname: rawInput.hostname,
    mac: rawInput.pxeMac,
    ip: rawInput.ipAddress,
    groups: Array.isArray(rawInput.nodeGroups) ? rawInput.nodeGroups.join(",") : rawInput.nodeGroup,
    bmcAddress: rawInput.bmcAddress,
    bmcMethod: rawInput.bmcMethod || "ipmi",
    bmcPrivilege: rawInput.bmcPrivilege || "operator",
    bmcUser: rawInput.bmcUser,
    bmcPassword: rawInput.bmcPassword,
    rootPassword: rawInput.rootPassword,
    rootPasswordConfirm: rawInput.rootPassword,
    allowUpdate: rawInput.allowUpdate === true
  });
  const overview = await getOverview();
  const exists = (overview.nodes || []).some((node) => node.name === input.nodeName);
  if (exists && rawInput.createOnly === true) {
    return { ok: false, code: "NODE_ALREADY_EXISTS", message: `节点 ${input.nodeName} 已存在；新增流程禁止覆盖其 Confluent 属性。` };
  }
  const writePlan = buildNodeWritePlan(input, { exists, identityOnly: true });
  const writeResult = await cli(writePlan.command, writePlan.args, { timeout: commandTimeoutMs });
  if (!writeResult.ok) return { ok: false, message: "节点基础属性写入 Confluent 失败。" };
  const secretWrites = [
    ["crypted.rootpassword", input.rootPassword],
    ["bmcuser", input.bmcUser],
    ["bmcpass", input.bmcPassword]
  ].filter(([, value]) => value);
  for (const [attribute, value] of secretWrites) {
    const result = await writeSecretAttribute(input.nodeName, attribute, value);
    if (!result.ok) return { ok: false, message: `节点已定义，但受保护属性 ${attribute} 写入失败。` };
  }
  const hostsResult = await runAdminAction("refresh-hosts");
  overviewCache = { expiresAt: 0, value: null };
  return { ok: hostsResult.ok, message: hostsResult.ok ? "节点身份、网络和 IPMI 凭据已写入 Confluent。" : "节点属性已写入，但管理节点 /etc/hosts 更新失败。" };
}

async function renameConfluentNodeGroup({ from, to, nodes = [] }) {
  const completed = [];
  for (const node of nodes) {
    const previousGroups = Array.from(new Set((Array.isArray(node.groups) ? node.groups : String(node.groups || "").split(",")).map((name) => String(name).trim()).filter(Boolean)));
    if (!previousGroups.includes(from)) {
      return { ok: false, message: `节点 ${node.name} 的实际组属性中没有 ${from}，已停止改名以避免覆盖未知状态。`, failedNode: node.name, updatedNodes: completed.map((item) => item.name) };
    }
    const nextGroups = previousGroups.map((name) => name === from ? to : name);
    const result = await cli("nodeattrib", [node.name, `groups=${Array.from(new Set(nextGroups)).join(",")}`], { timeout: commandTimeoutMs });
    if (!result.ok) {
      const rollbackFailures = [];
      for (const changed of completed.reverse()) {
        const rollback = await cli("nodeattrib", [changed.name, `groups=${changed.previousGroups.join(",")}`], { timeout: commandTimeoutMs });
        if (!rollback.ok) rollbackFailures.push(changed.name);
      }
      overviewCache = { expiresAt: 0, value: null };
      return { ok: false, message: `节点 ${node.name} 的 Confluent 组属性更新失败；数据库未修改。`, failedNode: node.name, updatedNodes: completed.map((item) => item.name), rollbackFailures };
    }
    completed.push({ name: node.name, previousGroups });
  }
  overviewCache = { expiresAt: 0, value: null };
  return { ok: true, updatedNodes: completed.map((item) => item.name) };
}

async function handleApi(req, res, pathname, session, requestId) {
  try {
    if (pathname === "/api/confluent/health") {
      jsonResponse(res, 200, { success: true, service: "confluent-ui-proxy", time: new Date().toISOString() });
      return;
    }
    if (pathname === "/api/confluent/overview") {
      jsonResponse(res, 200, await getOverview());
      return;
    }
    if (pathname === "/api/confluent/command-map") {
      jsonResponse(res, 200, { success: true, commandMap });
      return;
    }
    if (pathname === "/api/confluent/audit" && req.method === "GET") {
      const events = await readAuditEvents(uiAuditPath, 200);
      jsonResponse(res, 200, { success: true, events });
      return;
    }
    if (pathname === "/api/confluent/pxe/preflight" && req.method === "GET") {
      jsonResponse(res, 200, await buildPxePreflight());
      return;
    }
    if (pathname === "/api/confluent/pxe/validate-node" && req.method === "POST") {
      const overview = await getOverview();
      const input = normalizeNodeInput(await readJsonBody(req));
      const validation = validateNodeInput(input, overview);
      const preflight = await buildPxePreflight();
      if (input.profile && !preflight.readyProfiles.includes(input.profile)) {
        validation.errors.push(`Profile ${input.profile} 未通过真实 PXE 预检，不能用于部署。`);
      }
      const commands = buildVmPxeCommands(input, { exists: Boolean(validation.existing) });
      jsonResponse(res, validation.errors.length ? 422 : 200, {
        success: validation.errors.length === 0,
        message: validation.errors.length ? "虚拟机节点参数未通过校验" : "虚拟机节点参数校验通过",
        input: publicNodeInput(input),
        errors: validation.errors,
        warnings: validation.warnings,
        commands,
        executeReady: validation.errors.length === 0
      });
      return;
    }
    if (pathname === "/api/confluent/pxe/define-node" && req.method === "POST") {
      const overview = await getOverview();
      const input = normalizeNodeInput(await readJsonBody(req));
      const validation = validateNodeInput(input, overview);
      const preflight = await buildPxePreflight();
      if (input.profile && !preflight.readyProfiles.includes(input.profile)) {
        validation.errors.push(`Profile ${input.profile} 未通过真实 PXE 预检，不能写入节点。`);
      }
      const commands = buildVmPxeCommands(input, { exists: Boolean(validation.existing) });
      if (validation.errors.length) {
        jsonResponse(res, 422, {
          success: false,
          message: "虚拟机节点参数未通过校验，未执行 nodedefine",
          errors: validation.errors,
          warnings: validation.warnings,
          commands
        });
        return;
      }
      if (!input.execute || input.confirmText !== input.nodeName) {
        jsonResponse(res, 200, {
          success: true,
          executed: false,
          message: "已生成 nodedefine 命令预览。真实写入前，需要 execute=true 且 confirmText 等于节点名。",
          warnings: validation.warnings,
          commands
        });
        return;
      }
      if ((input.rootPassword || input.bmcUser || input.bmcPassword) && !req.socket.encrypted) {
        jsonResponse(res, 426, { success: false, message: `root/BMC 凭据只能通过 HTTPS 提交，请使用 https://${req.headers.host?.split(":")[0] || "服务器"}:${httpsPort}。`, code: "HTTPS_REQUIRED" });
        return;
      }
      const result = await cli(commands.nodeWrite.command, commands.nodeWrite.args, { timeout: commandTimeoutMs });
      if (result.ok) {
        const secretWrites = [
          ["crypted.rootpassword", input.rootPassword],
          ["bmcuser", input.bmcUser],
          ["bmcpass", input.bmcPassword]
        ].filter(([, value]) => value);
        for (const [attribute, value] of secretWrites) {
          const secretResult = await writeSecretAttribute(input.nodeName, attribute, value);
          if (!secretResult.ok) {
            await audit(req, session, requestId, {
              action: "node.baseline.secret",
              target: input.nodeName,
              result: "failed",
              details: { attribute, stderr: secretResult.stderr }
            });
            jsonResponse(res, 500, {
              success: false,
              executed: true,
              message: `节点已定义，但受保护属性 ${attribute} 写入失败，已阻止继续部署。`,
              code: "SECRET_ATTRIBUTE_WRITE_FAILED",
              stderr: secretResult.stderr
            });
            return;
          }
        }
      }
      const hostsResult = result.ok
        ? await runAdminAction("refresh-hosts")
        : { ok: false, stdout: "", stderr: "节点写入失败，未更新 /etc/hosts。" };
      overviewCache = { expiresAt: 0, value: null };
      await audit(req, session, requestId, {
        action: validation.existing ? "node.update" : "node.define",
        target: input.nodeName,
        result: result.ok ? "success" : "failed",
        details: { groups: input.groups, profile: input.profile, hostname: input.hostname, ntpServers: input.ntpServers, sshTrustNodes: input.sshTrustNodes, bmcConfigured: Boolean(input.bmcAddress), command: result.command, hostsUpdated: hostsResult.ok, stderr: result.stderr || hostsResult.stderr }
      });
      jsonResponse(res, result.ok && hostsResult.ok ? 200 : 500, {
        success: result.ok && hostsResult.ok,
        executed: true,
        message: result.ok && hostsResult.ok
          ? validation.existing ? "节点属性已更新到 Confluent" : "节点定义已写入 Confluent"
          : result.ok ? "节点属性已写入，但管理节点 /etc/hosts 更新失败。" : `${commands.nodeWrite.command} 执行失败`,
        command: commands.define.join(" "),
        stdout: [result.stdout, hostsResult.stdout].filter(Boolean).join("\n"),
        stderr: result.stderr || hostsResult.stderr,
        durationMs: result.durationMs
      });
      return;
    }

    const profileBaselineMatch = pathname.match(/^\/api\/confluent\/profiles\/([^/]+)\/baseline$/);
    if (profileBaselineMatch && req.method === "GET") {
      const profile = decodeURIComponent(profileBaselineMatch[1]);
      jsonResponse(res, 200, { success: true, ...(await getProfileBaseline(profile)) });
      return;
    }
    if (profileBaselineMatch && req.method === "POST") {
      const profile = decodeURIComponent(profileBaselineMatch[1]);
      const body = await readJsonBody(req);
      if (!validateConfirmedAction(body, profile)) {
        jsonResponse(res, 200, { success: true, executed: false, message: `请输入 Profile 名称 ${profile} 确认应用安装基线。` });
        return;
      }
      const baseline = await applyProfileBaseline(profile);
      await audit(req, session, requestId, { action: "profile.baseline.apply", target: profile, result: "success", details: { backup: baseline.backup } });
      jsonResponse(res, 200, { success: true, executed: true, message: "Profile 安装基线已应用，后续重装节点将同步 hosts、启用 NTP 并转发系统日志。", ...baseline });
      return;
    }
    if (pathname === "/api/confluent/pxe/prepare-deploy" && req.method === "POST") {
      const overview = await getOverview();
      const input = normalizeNodeInput(await readJsonBody(req));
      const validation = validateNodeInput({ ...input, allowUpdate: true }, overview);
      const preflight = await buildPxePreflight();
      const commands = buildVmPxeCommands(input, { exists: true });
      if (!input.nodeName || !input.profile || !overview.profiles.includes(input.profile)) {
        jsonResponse(res, 422, {
          success: false,
          message: "节点名称或 Profile 不正确，未执行 nodedeploy",
          errors: validation.errors,
          commands
        });
        return;
      }
      if (!preflight.readyProfiles.includes(input.profile)) {
        jsonResponse(res, 422, {
          success: false,
          message: `Profile ${input.profile} 未通过真实 PXE 预检，已阻止部署。`,
          code: "PROFILE_NOT_READY",
          profile: preflight.profileFiles.find((item) => item.profile === input.profile)
        });
        return;
      }
      if (!input.execute || input.confirmText !== input.nodeName) {
        jsonResponse(res, 200, {
          success: true,
          executed: false,
          message: "已生成 prepare-only 部署命令预览。真实准备前，需要 execute=true 且 confirmText 等于节点名。",
          warnings: ["该命令会修改节点部署状态，但使用 -p 跳过 BMC，适合虚拟机手动 PXE 启动测试。"],
          commands
        });
        return;
      }
      const result = await cli("nodedeploy", ["-n", "-p", input.nodeName, input.profile], { timeout: commandTimeoutMs });
      overviewCache = { expiresAt: 0, value: null };
      await audit(req, session, requestId, {
        action: "deployment.prepare",
        target: input.nodeName,
        result: result.ok ? "success" : "failed",
        details: { profile: input.profile, prepareOnly: true, command: result.command, stderr: result.stderr }
      });
      jsonResponse(res, result.ok ? 200 : 500, {
        success: result.ok,
        executed: true,
        message: result.ok ? "PXE prepare-only 部署状态已写入，请手动让虚拟机从网络启动" : "nodedeploy -n -p 执行失败",
        command: commands.prepareDeploy.join(" "),
        stdout: result.stdout,
        stderr: result.stderr,
        durationMs: result.durationMs
      });
      return;
    }

    if (pathname === "/api/confluent/deployment/status" && req.method === "GET") {
      const target = new URL(req.url || "/", "http://localhost").searchParams.get("target") || nodeRange;
      jsonResponse(res, 200, await getDeploymentStatus(target));
      return;
    }

    if (pathname === "/api/confluent/deployment/cancel" && req.method === "POST") {
      const body = await readJsonBody(req);
      const target = String(body.target || "").trim();
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_,.\[\]-]{0,126}$/.test(target)) {
        jsonResponse(res, 422, { success: false, message: "部署取消目标格式不正确。", code: "INVALID_TARGET" });
        return;
      }
      if (!validateConfirmedAction(body, target)) {
        jsonResponse(res, 200, { success: true, executed: false, message: `请输入目标 ${target} 确认取消。`, command: `nodedeploy -c ${target}` });
        return;
      }
      const result = await cli("nodedeploy", ["-c", target], { timeout: commandTimeoutMs });
      await audit(req, session, requestId, { action: "deployment.cancel", target, result: result.ok ? "success" : "failed", details: { command: result.command, stderr: result.stderr } });
      jsonResponse(res, result.ok ? 200 : 500, { success: result.ok, executed: true, message: result.ok ? "部署请求已取消。" : "取消部署失败。", stdout: result.stdout, stderr: result.stderr });
      return;
    }

    if (pathname === "/api/confluent/deployment/verify" && req.method === "POST") {
      const body = await readJsonBody(req);
      const target = String(body.target || "").trim();
      if (!validateConfirmedAction(body, target)) {
        jsonResponse(res, 200, { success: true, executed: false, message: `请输入节点名 ${target} 后执行安装后 SSH 验证。`, command: `nodeshell ${target} hostname` });
        return;
      }
      const result = await cli("nodeshell", [target, "hostname"], { timeout: 15000 });
      await audit(req, session, requestId, { action: "deployment.verify", target, result: result.ok ? "success" : "failed", details: { command: result.command, stderr: result.stderr } });
      jsonResponse(res, result.ok ? 200 : 502, { success: result.ok, executed: true, message: result.ok ? "节点已能通过 SSH 响应，安装后验证通过。" : "节点暂时无法通过 SSH 验证。", stdout: result.stdout, stderr: result.stderr });
      return;
    }

    if (pathname === "/api/confluent/discovery/rescan" && req.method === "POST") {
      const body = await readJsonBody(req);
      if (!validateConfirmedAction(body, "RESCAN")) {
        jsonResponse(res, 200, { success: true, executed: false, message: "输入 RESCAN 后执行主动发现扫描。", command: "nodediscover rescan" });
        return;
      }
      const result = await cli("nodediscover", ["rescan"], { timeout: 30000 });
      overviewCache = { expiresAt: 0, value: null };
      await audit(req, session, requestId, { action: "discovery.rescan", target: "network", result: result.ok ? "success" : "failed", details: { command: result.command, stderr: result.stderr } });
      jsonResponse(res, result.ok ? 200 : 500, { success: result.ok, executed: true, message: result.ok ? "发现扫描已完成。" : "发现扫描失败。", stdout: result.stdout, stderr: result.stderr });
      return;
    }

    if (pathname === "/api/confluent/discovery/assign" && req.method === "POST") {
      const body = await readJsonBody(req);
      let assignPlan;
      try {
        assignPlan = buildDiscoveryAssignPlan(body);
      } catch (error) {
        jsonResponse(res, 422, { success: false, message: error instanceof Error ? error.message : "发现候选参数不正确。", code: "INVALID_DISCOVERY_ASSIGNMENT" });
        return;
      }
      const nodeName = String(body.nodeName).trim();
      const overview = await getOverview();
      const existing = overview.nodes.some((node) => node.name === nodeName);
      const groups = Array.from(new Set([...(String(body.groups || "").split(",").map((item) => item.trim()).filter(Boolean)), "everything"]));
      const definePlan = existing ? null : { command: "nodedefine", args: [nodeName, `groups=${groups.join(",")}`] };
      if (!validateConfirmedAction(body, nodeName)) {
        jsonResponse(res, 200, { success: true, executed: false, message: `请输入节点名 ${nodeName} 后执行发现绑定。`, commands: [definePlan, assignPlan].filter(Boolean) });
        return;
      }
      const defineResult = definePlan ? await cli(definePlan.command, definePlan.args, { timeout: commandTimeoutMs }) : { ok: true, stdout: "节点已存在，跳过 nodedefine。", stderr: "" };
      if (!defineResult.ok) {
        await audit(req, session, requestId, { action: "discovery.assign", target: nodeName, result: "failed", details: { stage: "define", stderr: defineResult.stderr } });
        jsonResponse(res, 500, { success: false, executed: true, message: "节点定义失败，未继续绑定发现记录。", stderr: defineResult.stderr });
        return;
      }
      const assignResult = await cli(assignPlan.command, assignPlan.args, { timeout: 30000 });
      overviewCache = { expiresAt: 0, value: null };
      await audit(req, session, requestId, { action: "discovery.assign", target: nodeName, result: assignResult.ok ? "success" : "failed", details: { command: assignResult.command, stderr: assignResult.stderr } });
      jsonResponse(res, assignResult.ok ? 200 : 500, { success: assignResult.ok, executed: true, message: assignResult.ok ? "发现候选已绑定为 Confluent 节点。" : "发现候选绑定失败，节点定义可能已保留。", stdout: `${defineResult.stdout}\n${assignResult.stdout}`.trim(), stderr: assignResult.stderr });
      return;
    }

    const attributeMatch = pathname.match(/^\/api\/confluent\/nodes\/([^/]+)\/attributes$/);
    if (attributeMatch && req.method === "GET") {
      const target = decodeURIComponent(attributeMatch[1]);
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,62}$/.test(target)) {
        jsonResponse(res, 422, { success: false, message: "节点名称格式不正确。", code: "INVALID_NODE" });
        return;
      }
      const result = await cli("nodeattrib", ["-b", target, "all"], { timeout: commandTimeoutMs });
      jsonResponse(res, result.ok ? 200 : 500, { success: result.ok, node: target, raw: result.stdout, command: result.command, message: result.ok ? "已读取节点属性及继承来源。" : "节点属性读取失败。", stderr: result.stderr });
      return;
    }

    if (pathname === "/api/confluent/attributes/apply" && req.method === "POST") {
      const body = await readJsonBody(req);
      const target = String(body.target || "").trim();
      const key = String(body.key || "").trim();
      const value = String(body.value ?? "").trim();
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,62}$/.test(target) || !/^[a-z][a-z0-9_.-]{1,127}$/i.test(key) || !value) {
        jsonResponse(res, 422, { success: false, message: "目标、属性名或属性值格式不正确。", code: "INVALID_ATTRIBUTE" });
        return;
      }
      if (key.startsWith("secret.")) {
        jsonResponse(res, 422, { success: false, message: "敏感属性不能通过通用接口写入，请使用受保护的凭据流程。", code: "SECRET_ATTRIBUTE_BLOCKED" });
        return;
      }
      if (!validateConfirmedAction(body, target)) {
        jsonResponse(res, 200, { success: true, executed: false, message: `请输入节点名 ${target} 确认写入。`, command: `nodeattrib ${target} ${key}=<value>` });
        return;
      }
      const result = await cli("nodeattrib", [target, `${key}=${value}`], { timeout: commandTimeoutMs });
      overviewCache = { expiresAt: 0, value: null };
      await audit(req, session, requestId, { action: "attribute.apply", target, result: result.ok ? "success" : "failed", details: { key, command: result.command, stderr: result.stderr } });
      jsonResponse(res, result.ok ? 200 : 500, { success: result.ok, executed: true, message: result.ok ? "节点属性已写入。" : "节点属性写入失败。", stdout: result.stdout, stderr: result.stderr });
      return;
    }

    if (pathname === "/api/confluent/attributes/clear" && req.method === "POST") {
      const body = await readJsonBody(req);
      const target = String(body.target || "").trim();
      const key = String(body.key || "").trim();
      if (!validateConfirmedAction(body, target)) {
        jsonResponse(res, 200, { success: true, executed: false, message: `请输入节点名 ${target} 确认清除覆盖。`, command: `nodeattrib -c ${target} ${key}` });
        return;
      }
      const result = await cli("nodeattrib", ["-c", target, key], { timeout: commandTimeoutMs });
      overviewCache = { expiresAt: 0, value: null };
      await audit(req, session, requestId, { action: "attribute.clear", target, result: result.ok ? "success" : "failed", details: { key, command: result.command, stderr: result.stderr } });
      jsonResponse(res, result.ok ? 200 : 500, { success: result.ok, executed: true, message: result.ok ? "节点属性覆盖已清除。" : "清除节点属性失败。", stdout: result.stdout, stderr: result.stderr });
      return;
    }

    const overview = await getOverview();
    if (pathname === "/api/confluent/nodes") {
      jsonResponse(res, 200, { success: true, nodes: overview.nodes, hardware: overview.hardware });
      return;
    }
    if (pathname === "/api/confluent/nodegroups") {
      jsonResponse(res, 200, { success: true, groups: overview.groups });
      return;
    }
    if (pathname === "/api/confluent/deployment") {
      const profileDiagnostics = await getProfileDiagnostics(overview.profiles);
      jsonResponse(res, 200, { success: true, profiles: overview.profiles, profileDiagnostics, osProfileDir });
      return;
    }
    if (pathname === "/api/confluent/discovery") {
      jsonResponse(res, 200, { success: true, discovery: overview.discovery });
      return;
    }
    if (pathname === "/api/confluent/version") {
      jsonResponse(res, 200, { success: true, version: overview.version, rpmPackages: overview.rpmPackages });
      return;
    }
    if (pathname === "/api/confluent/firmware") {
      jsonResponse(res, 200, await getFirmwareStatus());
      return;
    }
    notFound(res);
  } catch (error) {
    await audit(req, session, requestId, {
      action: "api.error",
      target: pathname,
      result: "failed",
      details: { reason: error instanceof Error ? error.message : String(error) }
    }).catch(() => {});
    jsonResponse(res, 500, {
      success: false,
      message: "读取 Confluent 后端状态失败",
      code: "CONFLUENT_PROXY_ERROR",
      requestId
    });
  }
}

async function serveStatic(req, res, pathname) {
  const requested = pathname === "/" ? "/index.html" : pathname;
  const resolved = path.normalize(path.join(distDir, requested));
  const safePath = resolved.startsWith(distDir) ? resolved : path.join(distDir, "index.html");
  const filePath = existsSync(safePath) ? safePath : path.join(distDir, "index.html");
  try {
    const info = await stat(filePath);
    if (!info.isFile()) throw new Error("not a file");
    const content = await readFile(filePath);
    res.writeHead(200, {
      "content-type": mimeTypes[path.extname(filePath)] || "application/octet-stream",
      "cache-control": filePath.endsWith("index.html") ? "no-cache" : "public, max-age=31536000, immutable"
    });
    res.end(content);
  } catch {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
}

const platformDatabase = createPlatformDatabase(platformDatabasePath);
const platformApi = createPlatformApi({
  database: platformDatabase,
  cli,
  runAdminAction,
  audit,
  jsonResponse,
  readJsonBody,
  materializeDir,
  scanPaths: scriptScanPaths,
  getDeploymentStatus,
  getPxePreflight: buildPxePreflight,
  getOverview,
  configureNodeIdentity: configurePlannedNodeIdentity,
  renameNodeGroup: renameConfluentNodeGroup,
  sanitize,
  nodeLogDir
});

const requestHandler = async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const requestId = randomUUID();
  res.setHeader("x-request-id", requestId);
  if (url.pathname.startsWith("/api/v2/")) {
    await proxyV2Api(req, res);
    return;
  }
  if (url.pathname.startsWith("/api/auth/")) {
    await handleAuth(req, res, url.pathname, requestId);
    return;
  }
  if (url.pathname.startsWith("/api/confluent/") || url.pathname.startsWith("/api/platform/")) {
    const session = getSession(req);
    if (!session) {
      jsonResponse(res, 401, { success: false, message: "登录已失效，请重新登录。", code: "UNAUTHORIZED", requestId });
      return;
    }
    if (!["GET", "HEAD"].includes(req.method || "GET") && !validateCsrf(session, req.headers["x-csrf-token"])) {
      jsonResponse(res, 403, { success: false, message: "安全校验失败，请刷新页面后重试。", code: "CSRF_INVALID", requestId });
      return;
    }
    if (url.pathname.startsWith("/api/platform/")) {
      const handled = await platformApi.handle(req, res, url.pathname, session, requestId);
      if (!handled) notFound(res);
      return;
    }
    await handleApi(req, res, url.pathname, session, requestId);
    return;
  }
  await serveStatic(req, res, url.pathname);
};

createServer(requestHandler).listen(port, host, () => {
  console.log(`confluent-ui listening on http://${host}:${port}`);
});

if (tlsCertPath && tlsKeyPath && existsSync(tlsCertPath) && existsSync(tlsKeyPath)) {
  createHttpsServer({ cert: await readFile(tlsCertPath), key: await readFile(tlsKeyPath) }, requestHandler).listen(httpsPort, httpsHost, () => {
    console.log(`confluent-ui listening on https://${httpsHost}:${httpsPort}`);
  });
}

import { execFile } from "node:child_process";
import { createServer } from "node:http";
import { chmodSync, chownSync, existsSync, unlinkSync } from "node:fs";
import { execFileSync } from "node:child_process";

const socketPath = process.env.CONFLUENT_UI_ADMIN_SOCKET || "/run/confluent-ui-admin.sock";
const helper = process.env.CONFLUENT_UI_ADMIN_HELPER || "/usr/local/sbin/confluent-ui-admin";

function respond(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 8192) reject(new Error("请求体过大。"));
    });
    req.on("end", () => {
      try { resolve(JSON.parse(body || "{}")); } catch { reject(new Error("请求格式不正确。")); }
    });
    req.on("error", reject);
  });
}

const server = createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/execute") {
    respond(res, 404, { success: false, message: "管理动作不存在。" });
    return;
  }
  try {
    const body = await readBody(req);
    const action = String(body.action || "");
    const target = String(body.target || "");
    if (!(["refresh-hosts", "baseline", "materialize", "service-check", "service-control", "service-remediate", "service-config", "iso-browser-list", "iso-import-check", "iso-import-start", "iso-import-status"].includes(action))) throw new Error("不支持的管理动作。");
    if (action === "baseline" && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,126}$/.test(target)) throw new Error("Profile 名称格式不正确。");
    if (action === "materialize" && !/^[0-9a-f-]{36}$/.test(target)) throw new Error("物化清单标识格式不正确。");
    if (["service-check", "service-control", "service-remediate"].includes(action) && !/^[a-z0-9-]{2,32}$/.test(target)) throw new Error("服务标识格式不正确。");
    if (action === "service-config" && !/^[0-9a-f-]{36}$/.test(target)) throw new Error("服务配置清单标识格式不正确。");
    if (action === "iso-browser-list" && (!target.startsWith("/") || target.includes(".."))) throw new Error("服务器目录路径格式不正确。");
    if (action === "iso-import-check" && (!target.startsWith("/") || !target.toLowerCase().endsWith(".iso") || target.includes(".."))) throw new Error("ISO 文件路径格式不正确。");
    if (["iso-import-start", "iso-import-status"].includes(action) && !/^[0-9a-f-]{36}$/.test(target)) throw new Error("ISO 导入任务标识格式不正确。");
    const operation = String(body.operation || "");
    if (action === "service-control" && !["start", "stop", "restart"].includes(operation)) throw new Error("服务操作不受支持。");
    if (action === "service-remediate" && operation !== "disable-dhcp-conflicts") throw new Error("自动修复动作不受支持。");
    const args = ["service-control", "service-remediate"].includes(action) ? [action, target, operation]
      : ["baseline", "materialize", "service-check", "service-config", "iso-browser-list", "iso-import-check", "iso-import-start", "iso-import-status"].includes(action) ? [action, target] : [action];
    const timeout = action === "materialize" || action === "service-config" ? 180000 : action === "iso-import-check" ? 120000 : 15000;
    execFile(helper, args, { timeout, maxBuffer: 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        respond(res, 500, { success: false, message: String(stderr || error.message).trim() || "管理动作执行失败。" });
        return;
      }
      try {
        respond(res, 200, JSON.parse(stdout));
      } catch {
        respond(res, 500, { success: false, message: "管理助手返回格式不正确。" });
      }
    });
  } catch (error) {
    respond(res, 422, { success: false, message: error instanceof Error ? error.message : "管理请求失败。" });
  }
});

if (existsSync(socketPath)) unlinkSync(socketPath);
server.listen(socketPath, () => {
  const groupId = Number(execFileSync("/usr/bin/id", ["-g", "confluent"], { encoding: "utf8" }).trim());
  chownSync(socketPath, 0, groupId);
  chmodSync(socketPath, 0o660);
  process.stdout.write(`confluent-ui admin socket listening on ${socketPath}\n`);
});

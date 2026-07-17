import { spawnSync } from "node:child_process";

const hostnamePattern = /^[a-zA-Z0-9][a-zA-Z0-9.-]{0,62}$/;
const targetPattern = /^[a-zA-Z0-9][a-zA-Z0-9_,.\[\]-]{0,126}$/;
const profilePattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,126}$/;
const nodeGroupPattern = /^[a-z0-9]+$/;

export function validateNodeGroupName(value) {
  const name = String(value || "");
  const errors = [];
  if (!name) errors.push("节点组名不能为空。");
  if (name !== name.trim()) errors.push("节点组名前后不能有空格。");
  if (name.length > 63) errors.push("节点组名不能超过 63 个字符。");
  if (name && !nodeGroupPattern.test(name)) errors.push("节点组名只能由小写字母和数字组成。");
  return Array.from(new Set(errors));
}

export function normalizeNodeGroups(value) {
  const values = Array.isArray(value) ? value : String(value || "").split(",");
  return Array.from(new Set(values.map((item) => String(item).trim()).filter(Boolean)));
}

export function validateNodeGroupMembers(value) {
  const expression = String(value || "");
  if (!expression) return [];
  if (expression !== expression.trim()) return ["包含节点表达式前后不能有空格。"];
  if (expression.length > 1024) return ["包含节点表达式不能超过 1024 个字符。"];
  if (!/^[a-zA-Z0-9][a-zA-Z0-9,.[\]-]*$/.test(expression)) return ["包含节点只支持逗号分隔的节点名或 Confluent 节点范围，例如 bc01n[01-16]。"];
  return [];
}

export function normalizeMac(value) {
  const compact = String(value || "").trim().toLowerCase().replace(/[^0-9a-f]/g, "");
  if (compact.length !== 12) return String(value || "").trim().toLowerCase();
  return compact.match(/.{2}/g).join(":");
}

export function validateNodePlan(input = {}, options = {}) {
  const nodeGroups = normalizeNodeGroups(input.nodeGroups ?? input.nodeGroup);
  const value = {
    ...input,
    hostname: String(input.hostname || "").trim(),
    ipAddress: String(input.ipAddress || "").trim(),
    pxeMac: normalizeMac(input.pxeMac),
    bootMode: String(input.bootMode || "uefi").toLowerCase(),
    nodeGroups,
    nodeGroup: nodeGroups.join(","),
    purpose: String(input.purpose || "").trim(),
    bmcAddress: String(input.bmcAddress || "").trim()
  };
  const errors = [];
  const warnings = [];
  if (!hostnamePattern.test(value.hostname)) errors.push("主机名格式不正确。");
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value.ipAddress)) errors.push("IP 地址格式不正确。");
  if (!/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(value.pxeMac)) errors.push("PXE MAC 地址格式不正确。");
  if (!["uefi", "legacy"].includes(value.bootMode)) errors.push("启动模式只能是 UEFI 或 Legacy BIOS。");
  for (const group of nodeGroups) errors.push(...validateNodeGroupName(group));
  for (const key of ["rootPassword", "bmcPassword", "ipmiPassword", "password"]) {
    if (input[key] && !options.allowCredentials) errors.push("节点规划不能保存明文密码，请使用 Confluent 受保护属性或凭据引用。");
  }
  if (!value.nodeGroups.length) warnings.push("尚未分配节点组，组级属性和脚本策略不会生效。");
  if (!value.bmcAddress) warnings.push("尚未配置 BMC/IPMI 地址，电源与远程控制功能不可用。");
  return { value, errors: Array.from(new Set(errors)), warnings };
}

export function validateInstallTemplate(input = {}) {
  const errors = [];
  const warnings = [];
  if (!String(input.name || "").trim()) errors.push("模板名称不能为空。");
  if (!profilePattern.test(String(input.profileName || ""))) errors.push("必须选择有效的 Confluent Profile。");
  if (!String(input.timezone || "").trim()) errors.push("必须设置操作系统时区。");
  if (!String(input.partitioning || "").trim()) errors.push("必须设置磁盘分区策略。");
  if (!Array.isArray(input.packages) || input.packages.length === 0) errors.push("必须至少选择一个软件包或软件包组。");
  if (!Array.isArray(input.services) || input.services.length === 0) warnings.push("未设置安装后启用的系统服务。");
  if (Array.isArray(input.syncFiles) && input.syncFiles.some((file) => !/^\/[a-zA-Z0-9_./-]{1,255}$/.test(String(file)))) errors.push("同步文件必须使用不含空格的绝对路径。");
  if (/rootpw\s+[^-]/i.test(String(input.kickstartCustom || ""))) errors.push("Kickstart 补充内容中不能写入明文 root 密码。");
  return { errors, warnings };
}

export function validateScriptSource({ language, content }) {
  const source = String(content || "");
  const errors = [];
  const warnings = [];
  if (!source.trim()) errors.push("脚本内容不能为空。");
  if (!["bash", "python"].includes(language)) errors.push("脚本语言只支持 Bash 或 Python。");
  if (/rm\s+-[^\n]*r[^\n]*f|shutil\.rmtree/i.test(source)) warnings.push("脚本包含递归删除操作，发布前必须人工复核。");
  if (/mkfs\.|wipefs|dd\s+if=/i.test(source)) warnings.push("脚本包含磁盘破坏性操作，只能作为高风险脚本使用。");
  if (/curl[^\n]*\|\s*(?:ba)?sh|wget[^\n]*\|\s*(?:ba)?sh/i.test(source)) warnings.push("脚本包含下载后直接执行行为，建议固定校验和并拆分步骤。");
  if (/\b(?:password|passwd|secret|token)\s*=\s*['\"][^'\"]+['\"]/i.test(source)) warnings.push("脚本疑似包含硬编码凭据，请改用参数或受保护属性。");
  return { errors, warnings };
}

export function validateScriptWithRuntime({ language, content }) {
  const initial = validateScriptSource({ language, content });
  if (initial.errors.length) return initial;
  const runtime = language === "bash"
    ? spawnSync("/bin/bash", ["-n"], { input: content, encoding: "utf8", timeout: 5000 })
    : spawnSync("python3", ["-c", "import sys; compile(sys.stdin.read(), '<script>', 'exec')"], { input: content, encoding: "utf8", timeout: 5000 });
  if (runtime.error) initial.errors.push(`无法运行 ${language === "bash" ? "Bash" : "Python"} 语法检查：${runtime.error.message}`);
  if (runtime.status !== 0) initial.errors.push(String(runtime.stderr || "脚本语法检查失败。").trim());
  return initial;
}

export function resolveScriptPolicy({ node, groups = [], template = "", assignments = [] }) {
  const relevant = assignments.filter((item) => item.enabled !== false && (
    (item.scopeType === "group" && groups.includes(item.scopeName)) ||
    (item.scopeType === "template" && item.scopeName === template) ||
    (item.scopeType === "node" && item.scopeName === node)
  ));
  const scopeWeight = { group: 10, template: 20, node: 30 };
  relevant.sort((a, b) => (scopeWeight[a.scopeType] || 0) - (scopeWeight[b.scopeType] || 0) || Number(a.sortOrder || 0) - Number(b.sortOrder || 0));
  const selected = new Map();
  const conflicts = [];
  for (const assignment of relevant) {
    if (assignment.mode === "exclude") {
      selected.delete(assignment.scriptId);
      continue;
    }
    const existing = selected.get(assignment.scriptId);
    if (existing && existing.versionId !== assignment.versionId && assignment.scopeType === existing.scopeType) {
      conflicts.push(`脚本 ${assignment.scriptId} 在 ${assignment.scopeType} 范围存在多个版本。`);
      continue;
    }
    selected.set(assignment.scriptId, assignment);
  }
  return {
    scripts: Array.from(selected.values()).sort((a, b) => Number(a.sortOrder || 0) - Number(b.sortOrder || 0)),
    conflicts
  };
}

const operationDefinitions = {
  power_on: { command: "nodepower", args: ({ target }) => [target, "on"], risk: "high", label: "批量开机" },
  power_off: { command: "nodepower", args: ({ target }) => [target, "off"], risk: "critical", label: "批量关机" },
  power_reset: { command: "nodepower", args: ({ target }) => [target, "reset"], risk: "critical", label: "批量重启" },
  boot_pxe: { command: "nodeboot", args: ({ target }) => [target, "network"], risk: "high", label: "从 PXE 启动并重启" },
  boot_disk: { command: "nodeboot", args: ({ target }) => [target, "default"], risk: "high", label: "恢复本地磁盘启动" },
  run_command: { command: "nodeshell", args: ({ target, commandText }) => [target, commandText], risk: "critical", label: "批量执行命令", require: "commandText" },
  run_script: { command: "nodeapply", args: ({ target, scriptPath }) => ["-P", scriptPath, target], risk: "critical", label: "批量执行脚本", require: "scriptPath" },
  reinstall_prepare: { command: "nodedeploy", args: ({ target, profileName }) => ["-n", "-p", target, profileName], risk: "critical", label: "准备 PXE 重装（手动启动）", require: "profileName" },
  reinstall: { command: "nodedeploy", args: ({ target, profileName }) => ["-n", target, profileName], risk: "critical", label: "BMC 自动重装系统", require: "profileName" }
};

export function buildOperationPlan(input = {}) {
  const action = String(input.action || "");
  const definition = operationDefinitions[action];
  const target = String(input.target || "").trim();
  if (!definition) throw new Error("不支持的批量操作。");
  if (!targetPattern.test(target)) throw new Error("批量操作目标格式不正确。");
  if (definition.require && !String(input[definition.require] || "").trim()) throw new Error(`操作缺少 ${definition.require}。`);
  const nodes = Array.isArray(input.nodes) ? Array.from(new Set(input.nodes.map(String))).filter(Boolean) : [];
  return {
    action,
    label: definition.label,
    command: definition.command,
    args: definition.args({ ...input, target }),
    target,
    nodes,
    nodeCount: nodes.length,
    risk: definition.risk,
    confirmText: target
  };
}

export function isOperationConfirmed(plan, body) {
  return body?.execute === true && String(body.confirmText || "") === plan.confirmText;
}

export const supportedOperationActions = Object.entries(operationDefinitions).map(([value, definition]) => ({ value, label: definition.label, risk: definition.risk }));

export function parseCsv(source) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;
  const input = String(source || "").replace(/^\ufeff/, "");
  for (let index = 0; index <= input.length; index += 1) {
    const character = input[index] ?? "\n";
    if (quoted) {
      if (character === '"' && input[index + 1] === '"') { field += '"'; index += 1; }
      else if (character === '"') quoted = false;
      else field += character;
      continue;
    }
    if (character === '"' && field === "") { quoted = true; continue; }
    if (character === ",") { row.push(field.trim()); field = ""; continue; }
    if (character === "\n") {
      row.push(field.trim()); field = "";
      if (row.some((value) => value !== "")) rows.push(row);
      row = [];
      continue;
    }
    if (character !== "\r") field += character;
  }
  if (quoted) throw new Error("CSV 文件存在未闭合的引号。");
  if (rows.length < 2) return [];
  const headers = rows[0].map((header) => header.trim());
  if (new Set(headers).size !== headers.length) throw new Error("CSV 表头存在重复列。");
  return rows.slice(1).map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index] || ""])));
}

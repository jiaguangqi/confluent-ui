import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  buildOperationPlan,
  isOperationConfirmed,
  normalizeMac,
  normalizeNodeGroups,
  parseCsv,
  resolveScriptPolicy,
  supportedOperationActions,
  validateInstallTemplate,
  validateNodeGroupMembers,
  validateNodeGroupName,
  validateNodePlan,
  validateScriptWithRuntime
} from "./platform.js";

function responseError(error) {
  return error instanceof Error ? error.message : String(error);
}

function validateScriptMetadata(input) {
  const errors = [];
  if (!String(input.name || "").trim()) errors.push("脚本名称不能为空。");
  if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(String(input.slug || ""))) errors.push("脚本标识只能包含小写字母、数字和连字符。");
  if (!["prescript", "postscript"].includes(input.category)) errors.push("脚本类型只能是前置脚本或后置脚本。");
  if (!["bash", "python"].includes(input.language)) errors.push("脚本语言只支持 Bash 或 Python。");
  if (!["pre", "post", "firstboot"].includes(input.stage)) errors.push("脚本阶段只能是 pre、post 或 firstboot。");
  return errors;
}

function parseTargetNodes(output) {
  const nodes = [];
  for (const rawLine of String(output || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const candidate = line.includes(":") ? line.split(":", 1)[0] : line.split(/\s+/, 1)[0];
    if (/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,62}$/.test(candidate)) nodes.push(candidate);
  }
  return Array.from(new Set(nodes));
}

function parseNodeAttributes(output) {
  const nodes = new Map();
  for (const rawLine of String(output || "").split(/\r?\n/)) {
    const match = rawLine.match(/^([^:]+):\s+([^:]+):\s*(.*)$/);
    if (!match) continue;
    const [, node, attribute, value] = match;
    if (!nodes.has(node)) nodes.set(node, {});
    nodes.get(node)[attribute] = value.trim();
  }
  return nodes;
}

function publicPlan(plan) {
  return { action: plan.action, label: plan.label, target: plan.target, nodes: plan.nodes, nodeCount: plan.nodeCount, risk: plan.risk, confirmText: plan.confirmText, commandPreview: `${plan.command} ${plan.args.join(" ")}` };
}

function validateOperationDetails(input) {
  const errors = [];
  if (input.action === "run_command") {
    const command = String(input.commandText || "");
    if (command.length > 2000) errors.push("批量命令不能超过 2000 个字符。");
    if (/\b(?:password|passwd|secret|token)\s*=/i.test(command)) errors.push("批量命令中疑似包含凭据，已阻止提交。");
  }
  if (input.action === "run_script" && !/^(?:pre|post|firstboot)\.d\/[a-zA-Z0-9_.-]{1,100}$/.test(String(input.scriptPath || ""))) errors.push("脚本路径必须是 Profile 下受控的 pre.d、post.d 或 firstboot.d 文件。");
  return errors;
}

export function nodePlanRowsFromCsv(csv, workflowId) {
  const aliases = {
    hostname: ["hostname", "主机名", "节点名称"], purpose: ["purpose", "用途", "角色"], nodeGroups: ["nodeGroups", "nodeGroup", "节点组", "分组"],
    ipAddress: ["ipAddress", "IP地址", "IP 地址", "规划IP", "规划 IP"], pxeMac: ["pxeMac", "PXE MAC", "PXE_MAC", "MAC地址", "MAC 地址"],
    bmcAddress: ["bmcAddress", "BMC IP", "BMC/IPMI IP", "IPMI IP"], bmcUser: ["bmcUser", "IPMI用户", "IPMI user", "BMC用户"],
    bmcPassword: ["bmcPassword", "IPMI密码", "BMC密码"],
    bootMode: ["bootMode", "启动模式"], bmcPrivilege: ["bmcPrivilege", "IPMI权限", "BMC权限"], bmcMethod: ["bmcMethod", "IPMI协议", "BMC协议"]
  };
  const rawRows = parseCsv(csv);
  if (rawRows.length > 5000) throw new Error("单次最多导入 5000 个节点，请按节点组拆分文件。");
  const read = (row, key) => {
    const alias = aliases[key].find((candidate) => Object.hasOwn(row, candidate));
    return alias ? row[alias] : "";
  };
  return rawRows.map((row) => ({
    workflowId, hostname: read(row, "hostname"), purpose: read(row, "purpose"), nodeGroups: normalizeNodeGroups(read(row, "nodeGroups")),
    ipAddress: read(row, "ipAddress"), pxeMac: read(row, "pxeMac"), bmcAddress: read(row, "bmcAddress"),
    bmcUser: read(row, "bmcUser"), bmcPassword: read(row, "bmcPassword"),
    bootMode: String(read(row, "bootMode") || "uefi").toLowerCase(), bmcPrivilege: read(row, "bmcPrivilege") || "operator", bmcMethod: read(row, "bmcMethod") || "ipmi",
    bmcUserRef: "confluent:secret.hardwaremanagementuser", bmcPasswordRef: "confluent:secret.hardwaremanagementpassword", rootPasswordRef: "", hardware: {}
  }));
}

function credentialErrors(input, required = false) {
  const values = [input.bmcAddress, input.bmcUser, input.bmcPassword];
  const supplied = [input.bmcUser, input.bmcPassword].some((value) => String(value || "").trim());
  const errors = [];
  if (required && values.some((value) => !String(value || "").trim())) errors.push("IPMI 地址、IPMI 用户和 IPMI 密码必须完整填写。");
  if (!required && supplied && [input.bmcUser, input.bmcPassword].some((value) => !String(value || "").trim())) errors.push("更新 IPMI 凭据时必须同时填写用户和密码。");
  if (!['user', 'operator', 'administrator'].includes(String(input.bmcPrivilege || 'operator'))) errors.push("IPMI 权限只能是 user、operator 或 administrator。");
  if (!['ipmi', 'redfish'].includes(String(input.bmcMethod || 'ipmi'))) errors.push("硬件管理协议只能是 IPMI 或 Redfish。");
  return errors;
}

function stripCredentials(input) {
  const { bmcPassword, rootPassword, rootPasswordConfirm, ...safe } = input;
  return safe;
}

function publicNodePlanInput(input) {
  const safe = stripCredentials(input);
  const { bmcPassword } = input;
  return { ...safe, bmcCredentialProvided: Boolean(input.bmcUser && bmcPassword) };
}

function findCreateOnlyConflicts(input, plannedNodes = [], actualNodes = [], localGroups = [], actualGroups = []) {
  const candidate = {
    hostname: String(input.hostname || "").trim(),
    ipAddress: String(input.ipAddress || "").trim(),
    pxeMac: normalizeMac(input.pxeMac),
    bmcAddress: String(input.bmcAddress || "").trim()
  };
  const conflicts = [];
  const addConflict = (field, value, source, existingNode) => {
    if (!value || conflicts.some((item) => item.field === field && item.source === source && item.existingNode === existingNode)) return;
    const labels = { hostname: "主机名", ipAddress: "规划 IP", pxeMac: "PXE MAC", bmcAddress: "IPMI/BMC IP" };
    const sourceLabels = {
      database: "节点规划",
      confluent: "真实 Confluent 节点",
      node_group: "平台节点组",
      confluent_group: "真实 Confluent 节点组"
    };
    const action = source === "node_group" || source === "confluent_group" ? "占用" : "使用";
    conflicts.push({ field, value, source, existingNode, message: `${labels[field]} ${value} 已被${sourceLabels[source]} ${existingNode} ${action}。` });
  };
  for (const node of plannedNodes) {
    if (node.hostname === candidate.hostname) addConflict("hostname", candidate.hostname, "database", node.hostname);
    if (node.ipAddress === candidate.ipAddress) addConflict("ipAddress", candidate.ipAddress, "database", node.hostname);
    if (normalizeMac(node.pxeMac) === candidate.pxeMac) addConflict("pxeMac", candidate.pxeMac, "database", node.hostname);
    if (candidate.bmcAddress && String(node.bmcAddress || "").trim() === candidate.bmcAddress) addConflict("bmcAddress", candidate.bmcAddress, "database", node.hostname);
  }
  for (const node of actualNodes) {
    const name = String(node.name || node.hostname || "").trim();
    const ipAddress = String(node.ipAddress || node.ip || "").trim();
    const pxeMac = normalizeMac(node.pxeMac || node.mac || "");
    const bmcAddress = String(node.bmcAddress || node.bmc || "").trim();
    if (name === candidate.hostname) addConflict("hostname", candidate.hostname, "confluent", name);
    if (candidate.ipAddress && ipAddress === candidate.ipAddress) addConflict("ipAddress", candidate.ipAddress, "confluent", name || "未知节点");
    if (candidate.pxeMac && pxeMac === candidate.pxeMac) addConflict("pxeMac", candidate.pxeMac, "confluent", name || "未知节点");
    if (candidate.bmcAddress && bmcAddress === candidate.bmcAddress) addConflict("bmcAddress", candidate.bmcAddress, "confluent", name || "未知节点");
  }
  for (const group of localGroups) {
    const name = String(group.name || group || "").trim();
    if (name === candidate.hostname) addConflict("hostname", candidate.hostname, "node_group", name);
  }
  for (const group of actualGroups) {
    const name = String(group.name || group || "").trim();
    if (name === candidate.hostname) addConflict("hostname", candidate.hostname, "confluent_group", name);
  }
  return conflicts;
}

function actualGroupMembers(overview, groupName) {
  const explicitMembers = new Set((overview.groups || []).find((group) => group.name === groupName)?.nodes || []);
  return (overview.nodes || []).flatMap((node) => {
    const groups = normalizeNodeGroups(node.groups);
    if (!groups.includes(groupName) && !explicitMembers.has(node.name)) return [];
    return [{ name: node.name, groups: groups.includes(groupName) ? groups : [groupName, ...groups] }];
  });
}

async function scanDirectory(requestedPath, allowedPaths) {
  const allowed = [];
  for (const entry of allowedPaths) {
    try { allowed.push(await realpath(entry)); } catch { /* 跳过不存在的目录 */ }
  }
  const requested = await realpath(requestedPath);
  if (!allowed.some((entry) => requested === entry || requested.startsWith(`${entry}${path.sep}`))) throw new Error("扫描目录不在管理员配置的白名单中。");
  const queue = [requested];
  const files = [];
  while (queue.length && files.length < 200) {
    const directory = queue.shift();
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const fullPath = path.join(directory, entry.name);
      if (entry.isDirectory()) queue.push(fullPath);
      if (!entry.isFile()) continue;
      const info = await stat(fullPath);
      if (info.size > 1024 * 1024) continue;
      const content = await readFile(fullPath, "utf8").catch(() => "");
      const language = content.startsWith("#!") && /python/.test(content.split("\n", 1)[0]) || fullPath.endsWith(".py") ? "python" : "bash";
      files.push({ path: fullPath, name: entry.name, language, size: info.size, modifiedAt: info.mtime.toISOString() });
      if (files.length >= 200) break;
    }
  }
  return files;
}

async function readAllowedScript(requestedPath, allowedPaths) {
  const allowed = [];
  for (const entry of allowedPaths) {
    try { allowed.push(await realpath(entry)); } catch { /* 跳过不存在的目录 */ }
  }
  const requested = await realpath(requestedPath);
  if (!allowed.some((entry) => requested === entry || requested.startsWith(`${entry}${path.sep}`))) throw new Error("脚本文件不在管理员配置的扫描白名单中。");
  const info = await stat(requested);
  if (!info.isFile() || info.size > 1024 * 1024) throw new Error("脚本文件不存在或超过 1 MiB 限制。");
  return readFile(requested, "utf8");
}

function uniqueSorted(values) {
  return Array.from(new Set(values.map((value) => String(value || "").trim()).filter(Boolean))).sort((a, b) => a.localeCompare(b));
}

function scriptVersionForAssignment(database, script, assignment) {
  const versions = database.listScriptVersions?.(script.id) || [];
  const selected = versions.find((version) => version.id === assignment.versionId) || script.currentVersion;
  if (!selected || (!selected.publishedAt && selected.id !== script.currentVersion?.id)) return null;
  return selected;
}

export function buildTemplateScriptManifest(database, template) {
  const assignments = database.listAssignments().filter((item) => item.enabled !== false);
  const workflows = database.listWorkflows().filter((workflow) => workflow.templateId === template.id);
  const targetNodes = workflows.flatMap((workflow) => database.listNodePlans(workflow.id));
  const allNodeNames = uniqueSorted(targetNodes.map((node) => node.hostname));
  const rows = new Map();
  const conflicts = [];

  const addSelection = (assignment, node = null) => {
    if (assignment.mode === "exclude") return;
    const script = database.getScript(assignment.scriptId);
    if (script?.status !== "published") return;
    const version = scriptVersionForAssignment(database, script, assignment);
    if (!version) return;
    const key = `${script.id}:${version.id}:${script.stage}:${Number(assignment.sortOrder || 100)}`;
    if (!rows.has(key)) {
      rows.set(key, {
        assignment,
        script,
        version,
        nodes: new Set(),
        scopes: new Set(),
        guarded: assignment.scopeType !== "template"
      });
    }
    const row = rows.get(key);
    row.guarded = row.guarded || assignment.scopeType !== "template";
    row.scopes.add(`${assignment.scopeType}:${assignment.scopeName}`);
    if (node) row.nodes.add(node.hostname);
  };

  if (targetNodes.length) {
    for (const node of targetNodes) {
      const resolved = resolveScriptPolicy({ node: node.hostname, groups: node.nodeGroups || [], template: template.id, assignments });
      conflicts.push(...resolved.conflicts.map((message) => `${node.hostname}: ${message}`));
      for (const assignment of resolved.scripts) addSelection(assignment, node);
    }
  } else {
    for (const assignment of assignments.filter((item) => item.scopeType === "template" && item.scopeName === template.id)) addSelection(assignment);
  }

  if (conflicts.length) {
    const error = new Error(`脚本策略存在冲突：${conflicts.join("；")}`);
    error.code = "SCRIPT_POLICY_CONFLICT";
    throw error;
  }

  const scripts = Array.from(rows.values()).map((row) => {
    const nodes = uniqueSorted(Array.from(row.nodes));
    const guarded = row.guarded || (targetNodes.length > 0 && nodes.length > 0 && nodes.length < allNodeNames.length);
    return {
      slug: row.script.slug,
      language: row.script.language,
      stage: row.script.stage,
      sortOrder: row.assignment.sortOrder,
      content: row.version.content,
      checksum: row.version.checksum || createHash("sha256").update(row.version.content).digest("hex"),
      targetMode: guarded ? "nodes" : "all",
      nodes: guarded ? nodes : [],
      scopes: Array.from(row.scopes).sort()
    };
  }).sort((a, b) => Number(a.sortOrder || 0) - Number(b.sortOrder || 0) || a.stage.localeCompare(b.stage) || a.slug.localeCompare(b.slug));

  return { scripts, targetNodes: allNodeNames, workflowCount: workflows.length };
}

async function readLogTail(file, maxBytes = 64 * 1024) {
  const handle = await open(file, "r");
  try {
    const info = await handle.stat();
    const length = Math.min(info.size, maxBytes);
    const buffer = Buffer.alloc(length);
    await handle.read(buffer, 0, length, Math.max(0, info.size - length));
    return buffer.toString("utf8").split(/\r?\n/).slice(-200).join("\n");
  } finally { await handle.close(); }
}

async function collectNodeLogs(nodes, logRoot, sanitize) {
  const rows = [];
  for (const node of nodes.slice(0, 100)) {
    const directory = path.join(logRoot, node);
    try {
      const entries = (await readdir(directory, { withFileTypes: true })).filter((entry) => entry.isFile()).slice(0, 20);
      const files = [];
      for (const entry of entries) {
        const file = path.join(directory, entry.name); const info = await stat(file);
        files.push({ file, name: entry.name, modifiedAt: info.mtime.toISOString(), size: info.size });
      }
      files.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
      rows.push({ node, available: files.length > 0, files: await Promise.all(files.slice(0, 3).map(async (file) => ({ name: file.name, modifiedAt: file.modifiedAt, size: file.size, tail: sanitize(await readLogTail(file.file)) }))) });
    } catch (error) { rows.push({ node, available: false, files: [], errorCode: error?.code || "UNKNOWN", message: error?.code === "ENOENT" ? "尚未收到该节点的集中日志。" : "节点日志目录不可读。" }); }
  }
  return rows;
}

export function createPlatformApi({ database, cli, runAdminAction, audit, jsonResponse, readJsonBody, materializeDir, scanPaths, getDeploymentStatus, getPxePreflight = async () => null, getOverview = async () => ({ nodes: [] }), configureNodeIdentity = async () => ({ ok: true }), renameNodeGroup = async () => ({ ok: true, updatedNodes: [] }), sanitize, nodeLogDir }) {
  async function resolveTarget(target) {
    const result = await cli("nodelist", [target], { timeout: 10000 });
    if (!result.ok) throw new Error(result.stderr || "Confluent 无法解析目标节点范围。");
    const nodes = parseTargetNodes(result.stdout);
    if (!nodes.length) throw new Error("目标范围没有解析到任何真实 Confluent 节点。");
    return nodes;
  }

  async function checkBmcReadiness(action, target, nodes) {
    if (!["power_on", "power_off", "power_reset", "boot_pxe", "boot_disk", "reinstall"].includes(action)) return { ok: true };
    const planned = new Map(database.listNodePlans().map((node) => [node.hostname, node]));
    const incomplete = nodes.filter((node) => planned.has(node) && !planned.get(node).bmcCredentialConfigured);
    if (incomplete.length) return { ok: false, message: `以下节点尚未完整配置 IPMI 凭据：${incomplete.slice(0, 20).join("、")}。` };
    const status = await cli("nodepower", [target, "status"], { timeout: 15000 });
    if (!status.ok) return { ok: false, message: "IPMI/BMC 状态读取失败，已阻止硬件操作。请检查管理地址、用户、密码、权限和网络连通性。" };
    return { ok: true };
  }

  async function checkDeploymentReadiness(action, target, nodes, profileName) {
    if (!["reinstall", "reinstall_prepare"].includes(action)) return { ok: true };
    const profile = String(profileName || "").trim();
    const preflight = await getPxePreflight();
    if (preflight && !preflight.readyProfiles?.includes(profile)) {
      return { ok: false, code: "PROFILE_NOT_READY", message: `Profile ${profile} 未通过 PXE 预检，已阻止重装。` };
    }
    const [networkResult, rootResult] = await Promise.all([
      cli("nodeattrib", [target, "net.hwaddr", "net.ipv4_address"], { timeout: 15000 }),
      cli("nodegroupattrib", ["everything", "crypted.rootpassword"], { timeout: 15000 })
    ]);
    if (!networkResult.ok || !rootResult.ok) return { ok: false, code: "NODE_DEPLOYMENT_NOT_READY", message: "无法读取节点 PXE 网络或全局 root 凭据状态，已阻止重装。" };
    const globalAttributes = parseNodeAttributes(rootResult.stdout);
    if (!globalAttributes.get("everything")?.["crypted.rootpassword"]) {
      return { ok: false, code: "PXE_ROOT_PASSWORD_NOT_CONFIGURED", message: "尚未在服务配置中设置统一的 PXE 安装 root 密码，已阻止重装。" };
    }
    const attributes = parseNodeAttributes(networkResult.stdout);
    const incomplete = [];
    for (const node of nodes) {
      const values = attributes.get(node) || {};
      const missing = [];
      if (!values["net.hwaddr"]) missing.push("PXE MAC");
      if (!values["net.ipv4_address"]) missing.push("OS IP");
      if (missing.length) incomplete.push(`${node}：${missing.join("、")}`);
    }
    if (incomplete.length) return { ok: false, code: "NODE_DEPLOYMENT_NOT_READY", message: `以下节点重装配置不完整：${incomplete.slice(0, 20).join("；")}。请先编辑节点补齐后再试。` };
    return { ok: true };
  }

  async function handle(req, res, pathname, session, requestId) {
    try {
      if (pathname === "/api/platform/dashboard" && req.method === "GET") {
        jsonResponse(res, 200, { success: true, summary: database.dashboard(), workflows: database.listWorkflows().slice(0, 5), jobs: database.listJobs(8) });
        return true;
      }
      if (pathname === "/api/platform/workflows" && req.method === "GET") {
        jsonResponse(res, 200, { success: true, workflows: database.listWorkflows() }); return true;
      }
      if (pathname === "/api/platform/workflows" && req.method === "POST") {
        const body = await readJsonBody(req);
        if (!String(body.name || "").trim() || !["new_cluster", "add_nodes", "reinstall_upgrade"].includes(body.type)) {
          jsonResponse(res, 422, { success: false, message: "工作流名称或类型不正确。", code: "INVALID_WORKFLOW" }); return true;
        }
        const workflow = database.createWorkflow(body);
        await audit(req, session, requestId, { action: "workflow.create", target: workflow.id, result: "success", details: { name: workflow.name, type: workflow.type } });
        jsonResponse(res, 201, { success: true, message: "部署工作流已创建。", workflow }); return true;
      }
      const workflowMatch = pathname.match(/^\/api\/platform\/workflows\/([^/]+)$/);
      if (workflowMatch && req.method === "PUT") {
        const body = await readJsonBody(req); const workflow = database.updateWorkflow(workflowMatch[1], body);
        if (!workflow) jsonResponse(res, 404, { success: false, message: "工作流不存在。", code: "NOT_FOUND" });
        else jsonResponse(res, 200, { success: true, message: "工作流已更新。", workflow });
        return true;
      }
      if (pathname === "/api/platform/node-groups" && req.method === "GET") {
        const plans = database.listNodePlans();
        const groups = database.listNodeGroups().map((group) => ({ ...group, assignedNodes: plans.filter((node) => node.nodeGroups.includes(group.name)).map((node) => node.hostname) }));
        jsonResponse(res, 200, { success: true, groups }); return true;
      }
      if (pathname === "/api/platform/node-groups" && req.method === "POST") {
        const body = await readJsonBody(req);
        const errors = [...validateNodeGroupName(body.name), ...validateNodeGroupMembers(body.memberExpression)];
        const overview = await getOverview();
        if ((overview.nodes || []).some((node) => node.name === body.name)) errors.push("节点组名不能与真实 Confluent 节点主机名同名。");
        if (errors.length) { jsonResponse(res, 422, { success: false, message: "节点组未通过校验。", errors }); return true; }
        const group = database.createNodeGroup(body);
        await audit(req, session, requestId, { action: "nodegroup.create", target: group.name, result: "success", details: { purpose: group.purpose } });
        jsonResponse(res, 201, { success: true, message: "节点组已创建，可用于节点多选和脚本策略。", group }); return true;
      }
      if (pathname === "/api/platform/node-groups/bulk" && req.method === "POST") {
        const body = await readJsonBody(req); const names = normalizeNodeGroups(body.names);
        const errors = names.flatMap((name) => validateNodeGroupName(name).map((message) => `${name || "空名称"}：${message}`));
        const overview = await getOverview(); const actualNames = new Set((overview.nodes || []).map((node) => node.name));
        for (const name of names) if (actualNames.has(name)) errors.push(`${name}：与真实 Confluent 节点主机名同名。`);
        if (!names.length || errors.length) { jsonResponse(res, 422, { success: false, message: "缺失节点组无法批量创建。", errors: errors.length ? errors : ["没有可创建的节点组名。"] }); return true; }
        const groups = names.map((name) => database.getNodeGroupByName(name) || database.createNodeGroup({ name, purpose: "由节点规划导入创建" }));
        await audit(req, session, requestId, { action: "nodegroup.bulk-create", target: names.join(","), result: "success", details: { count: groups.length } });
        jsonResponse(res, 201, { success: true, message: `已创建或确认 ${groups.length} 个节点组。`, groups }); return true;
      }
      const nodeGroupMatch = pathname.match(/^\/api\/platform\/node-groups\/([^/]+)$/);
      if (nodeGroupMatch && req.method === "PUT") {
        const body = await readJsonBody(req); const current = database.getNodeGroup(nodeGroupMatch[1]);
        if (!current) { jsonResponse(res, 404, { success: false, message: "节点组不存在。", code: "NOT_FOUND" }); return true; }
        const next = { ...current, ...body };
        const errors = [...validateNodeGroupName(next.name), ...validateNodeGroupMembers(next.memberExpression)];
        const overview = await getOverview();
        if ((overview.nodes || []).some((node) => node.name === next.name)) errors.push("节点组名不能与真实 Confluent 节点主机名同名。");
        if (current.name !== next.name && (overview.groups || []).some((group) => group.name === next.name)) errors.push("目标组名已存在于真实 Confluent 节点组中，不能合并覆盖。");
        const duplicate = database.getNodeGroupByName(next.name);
        if (duplicate && duplicate.id !== current.id) errors.push("节点组名已经存在。");
        if (errors.length) { jsonResponse(res, 422, { success: false, message: "节点组未通过校验。", errors }); return true; }
        const members = current.name === next.name ? [] : actualGroupMembers(overview, current.name);
        if (current.name !== next.name) {
          const external = await renameNodeGroup({ from: current.name, to: next.name, nodes: members });
          if (!external.ok) {
            jsonResponse(res, 502, { success: false, message: external.message || "Confluent 节点组成员同步失败，数据库未修改。", code: "CONFLUENT_GROUP_RENAME_FAILED", failedNode: external.failedNode || "", rollbackFailures: external.rollbackFailures || [] }); return true;
          }
        }
        let group;
        try {
          group = database.updateNodeGroup(nodeGroupMatch[1], next);
        } catch (error) {
          if (current.name !== next.name) {
            const reverseMembers = members.map((node) => ({ ...node, groups: node.groups.map((name) => name === current.name ? next.name : name) }));
            const rollback = await renameNodeGroup({ from: next.name, to: current.name, nodes: reverseMembers }).catch((rollbackError) => ({ ok: false, message: responseError(rollbackError) }));
            if (!rollback?.ok) {
              jsonResponse(res, 500, { success: false, message: "数据库更新失败，且 Confluent 组属性自动恢复未完成，请立即按失败节点人工核对。", code: "GROUP_RENAME_ROLLBACK_FAILED", cause: responseError(error), rollbackMessage: rollback?.message || "未知回滚错误", rollbackFailures: rollback?.rollbackFailures || members.map((node) => node.name) }); return true;
            }
          }
          throw error;
        }
        await audit(req, session, requestId, { action: "nodegroup.update", target: group.name, result: "success", details: { renamedFrom: group.renamedFrom, affectedNodeCount: group.affectedNodeCount, affectedAssignmentCount: group.affectedAssignmentCount, confluentNodeCount: members.length } });
        jsonResponse(res, 200, { success: true, message: group.renamedFrom ? `节点组已改名，并联动 ${group.affectedNodeCount} 个规划节点、${group.affectedAssignmentCount} 条脚本策略和 ${members.length} 个 Confluent 节点。` : "节点组已更新。", group }); return true;
      }
      if (nodeGroupMatch && req.method === "DELETE") {
        const deleted = database.deleteNodeGroup(nodeGroupMatch[1]);
        jsonResponse(res, deleted ? 200 : 404, { success: deleted, message: deleted ? "节点组已删除；不会在重启后自动恢复。" : "节点组不存在。" }); return true;
      }
      if (pathname === "/api/platform/node-plans" && req.method === "GET") {
        const workflowId = new URL(req.url, "http://localhost").searchParams.get("workflowId") || "";
        jsonResponse(res, 200, { success: true, nodes: database.listNodePlans(workflowId) }); return true;
      }
      if (pathname === "/api/platform/node-plans/validate" && req.method === "POST") {
        const validation = validateNodePlan(await readJsonBody(req));
        jsonResponse(res, validation.errors.length ? 422 : 200, { success: !validation.errors.length, ...validation }); return true;
      }
      if (pathname === "/api/platform/node-plans/import" && req.method === "POST") {
        const body = await readJsonBody(req);
        if (!database.getWorkflow(String(body.workflowId || ""))) { jsonResponse(res, 422, { success: false, message: "导入目标工作流不存在。" }); return true; }
        const rows = nodePlanRowsFromCsv(String(body.csv || ""), String(body.workflowId));
        if (!rows.length) { jsonResponse(res, 422, { success: false, message: "CSV 中没有可导入的数据行。" }); return true; }
        if (rows.some((row) => row.bmcPassword) && !req.socket.encrypted) { jsonResponse(res, 426, { success: false, message: "包含 IPMI 凭据的 CSV 只能通过 HTTPS 上传。", code: "HTTPS_REQUIRED" }); return true; }
        const validations = rows.map((row, index) => ({ row: index + 2, input: row, ...validateNodePlan(row, { allowCredentials: true }), credentialErrors: credentialErrors(row, true) }));
        const seen = { hostname: new Map(), ipAddress: new Map(), pxeMac: new Map(), bmcAddress: new Map() };
        const duplicateLabels = { hostname: "主机名", ipAddress: "规划 IP", pxeMac: "PXE MAC", bmcAddress: "IPMI/BMC IP" };
        for (const item of validations) {
          for (const key of Object.keys(seen)) {
            const value = item.value[key];
            if (!value) continue;
            if (seen[key].has(value)) item.errors.push(`CSV 第 ${seen[key].get(value)} 行与第 ${item.row} 行的${duplicateLabels[key]}重复。`);
            else seen[key].set(value, item.row);
          }
        }
        const groupUsageRows = new Map();
        for (const item of validations) {
          for (const group of item.value.nodeGroups) if (!groupUsageRows.has(group)) groupUsageRows.set(group, item.row);
        }
        for (const item of validations) {
          const groupRow = groupUsageRows.get(item.value.hostname);
          if (groupRow) item.errors.push(`主机名 ${item.value.hostname} 与 CSV 第 ${groupRow} 行使用的节点组同名。`);
        }
        const errors = validations.flatMap((item) => [...item.errors, ...item.credentialErrors].map((message) => ({ row: item.row, message })));
        if (errors.length) { jsonResponse(res, 422, { success: false, message: `CSV 有 ${errors.length} 个阻塞问题，未写入任何节点。`, errors, preview: validations.map((item) => ({ row: item.row, ...publicNodePlanInput(item.value), warnings: item.warnings })) }); return true; }
        const overview = await getOverview();
        const plannedNodes = database.listNodePlans();
        const localGroups = database.listNodeGroups();
        const importConflicts = validations.flatMap((item) => findCreateOnlyConflicts(item.value, plannedNodes, overview.nodes || [], localGroups, overview.groups || []).map((conflict) => ({ row: item.row, ...conflict })));
        if (importConflicts.length) {
          jsonResponse(res, 409, { success: false, message: `CSV 导入只允许新增节点，检测到 ${importConflicts.length} 个既有数据冲突；未调用 Confluent，也未修改数据库。`, code: "IMPORT_CREATE_ONLY_CONFLICT", conflicts: importConflicts, preview: validations.slice(0, 100).map((item) => ({ row: item.row, ...publicNodePlanInput(item.value), warnings: item.warnings })) }); return true;
        }
        const knownGroups = new Set(database.listNodeGroups().map((group) => group.name));
        const missingGroups = Array.from(new Set(validations.flatMap((item) => item.value.nodeGroups).filter((name) => !knownGroups.has(name)))).sort();
        const preview = validations.slice(0, 100).map((item) => ({ row: item.row, ...publicNodePlanInput(item.value), bmcCredentialProvided: Boolean(item.input.bmcUser && item.input.bmcPassword), warnings: item.warnings }));
        if (body.execute && missingGroups.length) { jsonResponse(res, 409, { success: false, message: `有 ${missingGroups.length} 个节点组尚未创建，请先一键添加。`, code: "NODE_GROUPS_MISSING", missingGroups, preview }); return true; }
        if (!body.execute || body.confirmText !== String(rows.length)) {
          jsonResponse(res, 200, { success: true, executed: false, message: missingGroups.length ? `已校验 ${rows.length} 个节点，需先创建 ${missingGroups.length} 个缺失节点组。` : `已校验 ${rows.length} 个节点。输入节点数量 ${rows.length} 后确认导入。`, count: rows.length, confirmText: String(rows.length), missingGroups, preview }); return true;
        }
        const configured = [];
        for (const item of validations) {
          const result = await configureNodeIdentity({ ...item.input, createOnly: true });
          if (!result.ok) { jsonResponse(res, result.code === "NODE_ALREADY_EXISTS" ? 409 : 502, { success: false, executed: true, message: result.message || `节点 ${item.value.hostname} 写入 Confluent 失败；已成功配置的前序节点可安全重试。`, code: result.code === "NODE_ALREADY_EXISTS" ? "IMPORT_CREATE_ONLY_CONFLICT" : "CONFLUENT_NODE_CONFIG_FAILED", configured, failedNode: item.value.hostname }); return true; }
          configured.push(item.value.hostname);
        }
        const created = database.createNodePlans(validations.map((item) => ({ ...stripCredentials(item.value), bmcCredentialConfigured: true, rootCredentialConfigured: false, validation: { warnings: item.warnings } })));
        await audit(req, session, requestId, { action: "nodeplan.import", target: String(body.workflowId), result: "success", details: { count: created.length } });
        jsonResponse(res, 201, { success: true, executed: true, message: `已新增导入 ${created.length} 个节点规划，未覆盖任何既有节点。`, count: created.length }); return true;
      }
      if (pathname === "/api/platform/node-plans" && req.method === "POST") {
        const body = await readJsonBody(req); const validation = validateNodePlan(body, { allowCredentials: true });
        validation.errors.push(...credentialErrors(body, true));
        if (validation.errors.length) { jsonResponse(res, 422, { success: false, message: "节点规划未通过校验。", ...validation }); return true; }
        const missingGroups = validation.value.nodeGroups.filter((name) => !database.getNodeGroupByName(name));
        if (missingGroups.length) { jsonResponse(res, 409, { success: false, message: "所选节点组不存在，请先创建。", code: "NODE_GROUPS_MISSING", missingGroups }); return true; }
        if (!req.socket.encrypted) { jsonResponse(res, 426, { success: false, message: "节点和 IPMI 凭据只能通过 HTTPS 保存。", code: "HTTPS_REQUIRED" }); return true; }
        const overview = await getOverview();
        const conflicts = findCreateOnlyConflicts(validation.value, database.listNodePlans(), overview.nodes || [], database.listNodeGroups(), overview.groups || []);
        if (conflicts.length) { jsonResponse(res, 409, { success: false, message: `新增节点存在 ${conflicts.length} 个冲突：${conflicts.slice(0, 3).map((item) => item.message).join(" ")} 未调用 Confluent，也未修改数据库。`, code: "CREATE_ONLY_CONFLICT", conflicts }); return true; }
        const configured = await configureNodeIdentity({ ...body, ...validation.value, rootPassword: "", rootPasswordConfirm: "", createOnly: true });
        if (!configured.ok) { jsonResponse(res, configured.code === "NODE_ALREADY_EXISTS" ? 409 : 502, { success: false, message: configured.message || "节点身份和 IPMI 凭据写入 Confluent 失败。", code: configured.code === "NODE_ALREADY_EXISTS" ? "CREATE_ONLY_CONFLICT" : "CONFLUENT_NODE_CONFIG_FAILED" }); return true; }
        const node = database.createNodePlan({ ...stripCredentials(validation.value), workflowId: body.workflowId, bmcUserRef: "confluent:bmcuser", bmcPasswordRef: "confluent:bmcpass", rootPasswordRef: "", bmcPrivilege: body.bmcPrivilege, bmcMethod: body.bmcMethod, bmcCredentialConfigured: true, rootCredentialConfigured: false, hardware: body.hardware, validation: { warnings: validation.warnings } });
        await audit(req, session, requestId, { action: "nodeplan.create", target: node.hostname, result: "success", details: { workflowId: node.workflowId, pxeMac: node.pxeMac, ipAddress: node.ipAddress } });
        jsonResponse(res, 201, { success: true, message: "节点规划已保存。", node, warnings: validation.warnings }); return true;
      }
      const nodePlanMatch = pathname.match(/^\/api\/platform\/node-plans\/([^/]+)$/);
      if (nodePlanMatch && req.method === "PUT") {
        const body = await readJsonBody(req); const current = database.getNodePlan(nodePlanMatch[1]);
        if (!current) { jsonResponse(res, 404, { success: false, message: "节点规划不存在。", code: "NOT_FOUND" }); return true; }
        const merged = { ...current, ...body }; const validation = validateNodePlan(merged, { allowCredentials: true });
        validation.errors.push(...credentialErrors(body, false));
        if (validation.errors.length) { jsonResponse(res, 422, { success: false, message: "节点规划未通过校验。", ...validation }); return true; }
        const missingGroups = validation.value.nodeGroups.filter((name) => !database.getNodeGroupByName(name));
        if (missingGroups.length) { jsonResponse(res, 409, { success: false, message: "所选节点组不存在，请先创建。", code: "NODE_GROUPS_MISSING", missingGroups }); return true; }
        if (!req.socket.encrypted) { jsonResponse(res, 426, { success: false, message: "节点属性只能通过 HTTPS 更新。", code: "HTTPS_REQUIRED" }); return true; }
        const configured = await configureNodeIdentity({ ...merged, ...validation.value, rootPassword: "", rootPasswordConfirm: "", allowUpdate: true });
        if (!configured.ok) { jsonResponse(res, 502, { success: false, message: configured.message || "节点属性写入 Confluent 失败。", code: "CONFLUENT_NODE_CONFIG_FAILED" }); return true; }
        const node = database.updateNodePlan(nodePlanMatch[1], { ...stripCredentials(body), ...stripCredentials(validation.value), bmcCredentialConfigured: current.bmcCredentialConfigured || Boolean(body.bmcUser && body.bmcPassword), validation: { warnings: validation.warnings } });
        jsonResponse(res, 200, { success: true, message: "节点规划已更新。", node }); return true;
      }
      if (nodePlanMatch && req.method === "DELETE") {
        const deleted = database.deleteNodePlan(nodePlanMatch[1]);
        jsonResponse(res, deleted ? 200 : 404, { success: deleted, message: deleted ? "节点规划已删除。" : "节点规划不存在。" }); return true;
      }
      if (pathname === "/api/platform/images" && req.method === "GET") {
        jsonResponse(res, 200, { success: true, images: database.listImages() }); return true;
      }
      if (pathname === "/api/platform/images" && req.method === "POST") {
        const body = await readJsonBody(req);
        if (![body.name, body.osFamily, body.version, body.arch, body.sourcePath, body.profileName].every((value) => String(value || "").trim())) {
          jsonResponse(res, 422, { success: false, message: "镜像名称、系统、版本、架构、来源和 Profile 均为必填项。" }); return true;
        }
        const image = database.createImage(body); jsonResponse(res, 201, { success: true, message: "操作系统镜像已登记。", image }); return true;
      }
      const imageMatch = pathname.match(/^\/api\/platform\/images\/([^/]+)$/);
      if (imageMatch && req.method === "DELETE") {
        const deleted = database.deleteImage(imageMatch[1]); jsonResponse(res, deleted ? 200 : 404, { success: deleted, message: deleted ? "镜像登记已删除；Confluent Profile 未被修改。" : "镜像记录不存在。" }); return true;
      }
      if (pathname === "/api/platform/templates" && req.method === "GET") {
        jsonResponse(res, 200, { success: true, templates: database.listTemplates() }); return true;
      }
      if (pathname === "/api/platform/templates/validate" && req.method === "POST") {
        const validation = validateInstallTemplate(await readJsonBody(req));
        jsonResponse(res, validation.errors.length ? 422 : 200, { success: !validation.errors.length, ...validation }); return true;
      }
      if (pathname === "/api/platform/templates" && req.method === "POST") {
        const body = await readJsonBody(req); const validation = validateInstallTemplate(body);
        if (validation.errors.length) { jsonResponse(res, 422, { success: false, message: "安装模板未通过校验。", ...validation }); return true; }
        const template = database.createTemplate(body); jsonResponse(res, 201, { success: true, message: "安装模板已创建。", template, warnings: validation.warnings }); return true;
      }
      const templateMatch = pathname.match(/^\/api\/platform\/templates\/([^/]+)$/);
      if (templateMatch && req.method === "PUT") {
        const body = await readJsonBody(req); const current = database.getTemplate(templateMatch[1]);
        if (!current) { jsonResponse(res, 404, { success: false, message: "安装模板不存在。" }); return true; }
        const validation = validateInstallTemplate({ ...current, ...body });
        if (validation.errors.length) { jsonResponse(res, 422, { success: false, message: "安装模板未通过校验。", ...validation }); return true; }
        jsonResponse(res, 200, { success: true, message: "安装模板已更新。", template: database.updateTemplate(templateMatch[1], body), warnings: validation.warnings }); return true;
      }
      if (templateMatch && req.method === "DELETE") {
        const deleted = database.deleteTemplate(templateMatch[1]); jsonResponse(res, deleted ? 200 : 404, { success: deleted, message: deleted ? "安装模板已删除；Confluent Profile 未被修改。" : "安装模板不存在。" }); return true;
      }
      const materializeMatch = pathname.match(/^\/api\/platform\/templates\/([^/]+)\/materialize$/);
      if (materializeMatch && req.method === "POST") {
        const template = database.getTemplate(materializeMatch[1]);
        if (!template) { jsonResponse(res, 404, { success: false, message: "安装模板不存在。" }); return true; }
        const body = await readJsonBody(req);
        let policy;
        try {
          policy = buildTemplateScriptManifest(database, template);
        } catch (error) {
          jsonResponse(res, 409, { success: false, message: responseError(error), code: error.code || "SCRIPT_POLICY_CONFLICT" });
          return true;
        }
        const manifestId = randomUUID();
        const manifest = { id: manifestId, profile: template.profileName, templateId: template.id, generatedAt: new Date().toISOString(), syncFiles: template.syncFiles || [], targetNodes: policy.targetNodes, scripts: policy.scripts };
        if (!body.execute || body.confirmText !== template.profileName) {
          const guardedCount = manifest.scripts.filter((script) => script.targetMode === "nodes").length;
          const nodeText = policy.targetNodes.length ? `，覆盖 ${policy.targetNodes.length} 个规划节点` : "";
          const guardedText = guardedCount ? `，其中 ${guardedCount} 个脚本会按节点白名单执行` : "";
          jsonResponse(res, 200, { success: true, executed: false, message: `将向 Profile ${template.profileName} 写入 ${manifest.scripts.length} 个已发布脚本${guardedText}${nodeText}。输入 Profile 名称确认物化。`, manifest: { ...manifest, scripts: manifest.scripts.map(({ content, ...item }) => item) } }); return true;
        }
        if (!req.socket.encrypted) { jsonResponse(res, 426, { success: false, message: "Profile 脚本物化只能通过 HTTPS 执行。", code: "HTTPS_REQUIRED" }); return true; }
        await mkdir(materializeDir, { recursive: true, mode: 0o700 });
        await writeFile(path.join(materializeDir, `${manifestId}.json`), JSON.stringify(manifest), { mode: 0o600, flag: "wx" });
        const result = await runAdminAction("materialize", manifestId);
        await audit(req, session, requestId, { action: "template.materialize", target: template.profileName, result: result.ok ? "success" : "failed", details: { templateId: template.id, scriptCount: manifest.scripts.length, guardedScriptCount: manifest.scripts.filter((script) => script.targetMode === "nodes").length, targetNodeCount: policy.targetNodes.length, manifestId } });
        jsonResponse(res, result.ok ? 200 : 500, { success: result.ok, executed: true, message: result.ok ? "脚本策略已物化到 Confluent Profile。" : "脚本物化失败。", details: result.data || {}, error: result.ok ? "" : result.stderr }); return true;
      }
      if (pathname === "/api/platform/scripts" && req.method === "GET") {
        const scripts = database.listScripts().map((script) => ({ ...script, latestVersion: database.listScriptVersions(script.id)[0] || null }));
        jsonResponse(res, 200, { success: true, scripts }); return true;
      }
      if (pathname === "/api/platform/scripts/validate" && req.method === "POST") {
        const body = await readJsonBody(req); const validation = validateScriptWithRuntime(body);
        jsonResponse(res, validation.errors.length ? 422 : 200, { success: !validation.errors.length, ...validation }); return true;
      }
      if (pathname === "/api/platform/scripts/scan" && req.method === "POST") {
        const body = await readJsonBody(req); const files = await scanDirectory(String(body.path || ""), scanPaths);
        jsonResponse(res, 200, { success: true, files, limit: 200 }); return true;
      }
      if (pathname === "/api/platform/scripts/import" && req.method === "POST") {
        const body = await readJsonBody(req); const content = await readAllowedScript(String(body.path || ""), scanPaths);
        const language = String(body.language || (String(body.path).endsWith(".py") ? "python" : "bash"));
        const input = { ...body, language, content, sourceType: "import", sourcePath: String(body.path || "") };
        const metadataErrors = validateScriptMetadata(input); const validation = validateScriptWithRuntime(input); const errors = [...metadataErrors, ...validation.errors];
        if (errors.length) { jsonResponse(res, 422, { success: false, message: "导入脚本未通过校验。", errors, warnings: validation.warnings }); return true; }
        const script = database.createScript(input);
        const version = database.createScriptVersion(script.id, { ...input, version: 1, checksum: createHash("sha256").update(content).digest("hex"), validation });
        await audit(req, session, requestId, { action: "script.import", target: script.slug, result: "success", details: { sourcePath: input.sourcePath, language, version: 1 } });
        jsonResponse(res, 201, { success: true, message: "脚本已导入为草稿，请复核后发布。", script: database.getScript(script.id), version, warnings: validation.warnings }); return true;
      }
      if (pathname === "/api/platform/scripts" && req.method === "POST") {
        const body = await readJsonBody(req); const metadataErrors = validateScriptMetadata(body); const validation = validateScriptWithRuntime(body);
        const errors = [...metadataErrors, ...validation.errors];
        if (errors.length) { jsonResponse(res, 422, { success: false, message: "脚本未通过校验。", errors, warnings: validation.warnings }); return true; }
        const script = database.createScript(body);
        const version = database.createScriptVersion(script.id, { ...body, version: 1, checksum: createHash("sha256").update(body.content).digest("hex"), validation });
        jsonResponse(res, 201, { success: true, message: "脚本草稿已创建。", script: database.getScript(script.id), version, warnings: validation.warnings }); return true;
      }
      const scriptMatch = pathname.match(/^\/api\/platform\/scripts\/([^/]+)$/);
      if (scriptMatch && req.method === "PUT") {
        const body = await readJsonBody(req); const current = database.getScript(scriptMatch[1]);
        if (!current) { jsonResponse(res, 404, { success: false, message: "脚本不存在。" }); return true; }
        const errors = validateScriptMetadata({ ...current, ...body });
        if (errors.length) { jsonResponse(res, 422, { success: false, message: "脚本元数据不正确。", errors }); return true; }
        jsonResponse(res, 200, { success: true, message: "脚本信息已更新。", script: database.updateScript(scriptMatch[1], body) }); return true;
      }
      if (scriptMatch && req.method === "DELETE") {
        const deleted = database.deleteScript(scriptMatch[1]); jsonResponse(res, deleted ? 200 : 404, { success: deleted, message: deleted ? "脚本已删除。" : "脚本不存在。" }); return true;
      }
      const versionMatch = pathname.match(/^\/api\/platform\/scripts\/([^/]+)\/versions$/);
      if (versionMatch && req.method === "GET") {
        const script = database.getScript(versionMatch[1]);
        if (!script) { jsonResponse(res, 404, { success: false, message: "脚本不存在。" }); return true; }
        jsonResponse(res, 200, { success: true, versions: database.listScriptVersions(script.id) }); return true;
      }
      if (versionMatch && req.method === "POST") {
        const body = await readJsonBody(req); const script = database.getScript(versionMatch[1]);
        if (!script) { jsonResponse(res, 404, { success: false, message: "脚本不存在。" }); return true; }
        const validation = validateScriptWithRuntime({ language: script.language, content: body.content });
        if (validation.errors.length) { jsonResponse(res, 422, { success: false, message: "脚本未通过语法检查。", ...validation }); return true; }
        const versions = database.listScriptVersions(script.id); const version = database.createScriptVersion(script.id, { ...body, version: (versions[0]?.version || 0) + 1, checksum: createHash("sha256").update(body.content).digest("hex"), validation });
        jsonResponse(res, 201, { success: true, message: "新脚本版本已创建。", version, warnings: validation.warnings }); return true;
      }
      const publishMatch = pathname.match(/^\/api\/platform\/scripts\/([^/]+)\/publish$/);
      if (publishMatch && req.method === "POST") {
        const body = await readJsonBody(req); const script = database.getScript(publishMatch[1]);
        if (!script) { jsonResponse(res, 404, { success: false, message: "脚本不存在。" }); return true; }
        const version = database.listScriptVersions(script.id).find((item) => item.id === body.versionId);
        if (!version) { jsonResponse(res, 422, { success: false, message: "待发布版本不存在。" }); return true; }
        jsonResponse(res, 200, { success: true, message: "脚本版本已发布。", script: database.publishScriptVersion(script.id, version.id) }); return true;
      }
      if (pathname === "/api/platform/script-assignments" && req.method === "GET") {
        jsonResponse(res, 200, { success: true, assignments: database.listAssignments() }); return true;
      }
      if (pathname === "/api/platform/script-assignments" && req.method === "POST") {
        const body = await readJsonBody(req);
        if (!body.scopeType || !body.scopeName || !body.scriptId || !body.versionId) { jsonResponse(res, 422, { success: false, message: "脚本分配缺少范围、对象、脚本或版本。" }); return true; }
        if (body.scopeType === "group" && !database.getNodeGroupByName(String(body.scopeName))) { jsonResponse(res, 422, { success: false, message: "脚本分配的节点组不存在，请先在节点组管理中创建。" }); return true; }
        const assignment = database.createAssignment(body); jsonResponse(res, 201, { success: true, message: "脚本策略已保存。", assignment }); return true;
      }
      const assignmentMatch = pathname.match(/^\/api\/platform\/script-assignments\/([^/]+)$/);
      if (assignmentMatch && req.method === "PUT") {
        const assignment = database.updateAssignment(assignmentMatch[1], await readJsonBody(req));
        jsonResponse(res, assignment ? 200 : 404, { success: Boolean(assignment), message: assignment ? "脚本分配顺序已更新。" : "脚本分配不存在。", assignment }); return true;
      }
      if (assignmentMatch && req.method === "DELETE") {
        const deleted = database.deleteAssignment(assignmentMatch[1]); jsonResponse(res, deleted ? 200 : 404, { success: deleted, message: deleted ? "脚本分配已删除。" : "脚本分配不存在。" }); return true;
      }
      if (pathname === "/api/platform/script-plan/resolve" && req.method === "POST") {
        const body = await readJsonBody(req); const resolved = resolveScriptPolicy({ ...body, assignments: database.listAssignments() });
        jsonResponse(res, resolved.conflicts.length ? 409 : 200, { success: !resolved.conflicts.length, ...resolved }); return true;
      }
      if (pathname === "/api/platform/jobs" && req.method === "GET") {
        jsonResponse(res, 200, { success: true, jobs: database.listJobs() }); return true;
      }
      if (pathname === "/api/platform/deployment-monitor" && req.method === "GET") {
        const target = new URL(req.url, "http://localhost").searchParams.get("target") || "everything";
        const nodes = await resolveTarget(target);
        const [deployment, logs] = await Promise.all([getDeploymentStatus(target), collectNodeLogs(nodes, nodeLogDir, sanitize)]);
        jsonResponse(res, 200, { success: true, target, nodes, deployment, logs, generatedAt: new Date().toISOString() }); return true;
      }
      if (pathname === "/api/platform/operations/actions" && req.method === "GET") {
        jsonResponse(res, 200, { success: true, actions: supportedOperationActions }); return true;
      }
      if (pathname === "/api/platform/operations/preview" && req.method === "POST") {
        const body = await readJsonBody(req); const detailErrors = validateOperationDetails(body);
        if (detailErrors.length) { jsonResponse(res, 422, { success: false, message: "批量操作参数不安全。", errors: detailErrors }); return true; }
        const nodes = await resolveTarget(String(body.target || "")); const deploymentReadiness = await checkDeploymentReadiness(body.action, String(body.target || ""), nodes, body.profileName);
        if (!deploymentReadiness.ok) { jsonResponse(res, 409, { success: false, message: deploymentReadiness.message, code: deploymentReadiness.code, nodes }); return true; }
        const readiness = await checkBmcReadiness(body.action, String(body.target || ""), nodes);
        if (!readiness.ok) { jsonResponse(res, 409, { success: false, message: readiness.message, code: "BMC_NOT_READY", nodes }); return true; }
        const plan = buildOperationPlan({ ...body, nodes });
        jsonResponse(res, 200, { success: true, executed: false, message: `已解析 ${nodes.length} 个真实节点，请核对后输入目标范围确认。`, plan: publicPlan(plan) }); return true;
      }
      if (pathname === "/api/platform/operations/execute" && req.method === "POST") {
        const body = await readJsonBody(req); const detailErrors = validateOperationDetails(body);
        if (detailErrors.length) { jsonResponse(res, 422, { success: false, message: "批量操作参数不安全。", errors: detailErrors }); return true; }
        const nodes = await resolveTarget(String(body.target || "")); const deploymentReadiness = await checkDeploymentReadiness(body.action, String(body.target || ""), nodes, body.profileName);
        if (!deploymentReadiness.ok) { jsonResponse(res, 409, { success: false, message: deploymentReadiness.message, code: deploymentReadiness.code, nodes }); return true; }
        const readiness = await checkBmcReadiness(body.action, String(body.target || ""), nodes);
        if (!readiness.ok) { jsonResponse(res, 409, { success: false, message: readiness.message, code: "BMC_NOT_READY", nodes }); return true; }
        const plan = buildOperationPlan({ ...body, nodes });
        if (!isOperationConfirmed(plan, body)) { jsonResponse(res, 200, { success: true, executed: false, message: `输入目标范围 ${plan.confirmText} 并勾选执行确认后才会下发。`, plan: publicPlan(plan) }); return true; }
        if (!req.socket.encrypted) { jsonResponse(res, 426, { success: false, message: "批量写操作只能通过 HTTPS 执行。", code: "HTTPS_REQUIRED" }); return true; }
        const job = database.createJob({ type: plan.action, name: plan.label, target: { expression: plan.target, nodes }, config: { command: plan.command, args: plan.args }, nodes, createdBy: session.user });
        database.updateJob(job.id, { status: "running", startedAt: new Date().toISOString(), message: "命令已下发到 Confluent。" });
        database.updateJobNodes(job.id, { state: "running", stage: "command", progress: 10, message: "等待 Confluent 返回。", startedAt: new Date().toISOString() });
        const auditContext = { req, session, requestId };
        void cli(plan.command, plan.args, { timeout: body.timeoutMs || 120000 }).then(async (result) => {
          const finishedAt = new Date().toISOString();
          database.updateJob(job.id, { status: result.ok ? "completed" : "failed", progress: result.ok ? 100 : 0, message: result.ok ? "批量操作已完成。" : result.stderr || "批量操作失败。", finishedAt });
          database.updateJobNodes(job.id, { state: result.ok ? "completed" : "failed", stage: "finished", progress: result.ok ? 100 : 0, message: result.ok ? "操作完成。" : result.stderr || "操作失败。", finishedAt });
          await audit(auditContext.req, auditContext.session, auditContext.requestId, { action: `operation.${plan.action}`, target: plan.target, result: result.ok ? "success" : "failed", details: { nodeCount: nodes.length, command: result.command, stderr: result.stderr } });
        }).catch(() => {});
        jsonResponse(res, 202, { success: true, executed: true, message: "批量操作已进入后台任务，请在任务中心查看进度。", job: database.getJob(job.id) }); return true;
      }
      return false;
    } catch (error) {
      await audit(req, session, requestId, { action: "platform.error", target: pathname, result: "failed", details: { reason: responseError(error) } }).catch(() => {});
      const message = responseError(error);
      const status = /已存在|格式|不能为空|不支持|白名单|没有解析|不能|缺少|不存在|仍被/.test(message) ? 422 : 500;
      jsonResponse(res, status, { success: false, message, code: status === 422 ? "VALIDATION_FAILED" : "PLATFORM_ERROR", requestId });
      return true;
    }
  }
  return { handle };
}

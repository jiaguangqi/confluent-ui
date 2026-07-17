#!/usr/bin/env node
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, chownSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statfsSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { buildProfileBaselineFiles, upsertManagedBlock } from "./confluent.js";
import { parseOsdeployImportCheck } from "./iso-import.js";
import { buildPxeDhcpServiceConfig, validatePxeDhcpConfig } from "./pxe-dhcp.js";

const osProfileDir = process.env.CONFLUENT_OS_PROFILE_DIR || "/var/lib/confluent/public/os";
const privateProfileDir = process.env.CONFLUENT_PRIVATE_OS_PROFILE_DIR || "/var/lib/confluent/private/os";
const backupRoot = process.env.CONFLUENT_PROFILE_BACKUP_DIR || "/opt/confluent-backups/confluent-ui";
const confluent2hosts = process.env.CONFLUENT2HOSTS || "/opt/confluent/bin/confluent2hosts";
const osdeploy = process.env.CONFLUENT_OSDEPLOY || "/opt/confluent/bin/osdeploy";
const nodegroupattrib = process.env.CONFLUENT_NODEGROUPATTRIB || "/opt/confluent/bin/nodegroupattrib";
const materializeDir = process.env.CONFLUENT_UI_MATERIALIZE_DIR || "/var/lib/confluent-ui/materialize";
const serviceConfigManifestDir = process.env.SERVICE_CONFIG_MANIFEST_DIR || process.env.CONFLUENT_UI_SERVICE_CONFIG_MANIFEST_DIR || "/var/lib/confluent-ui/service-configs";
const isoImportManifestDir = process.env.ISO_IMPORT_MANIFEST_DIR || "/var/lib/confluent-ui/iso-imports";
const isoImportRunner = process.env.CONFLUENT_UI_ISO_IMPORT_RUNNER || "/opt/confluent-ui-v2/server/iso-import-runner.js";
const isoScanRoots = String(process.env.ISO_SCAN_PATHS || "/var/lib/confluent-ui/iso").split(",").map((value) => value.trim()).filter(Boolean);
const isoBrowserRoots = String(process.env.ISO_BROWSER_ROOTS || "/").split(",").map((value) => value.trim()).filter(Boolean);

const managedServices = {
  confluent: { unit: "confluent.service", operations: ["start", "stop", "restart"], configMode: "policy" },
  "pxe-dhcp": { unit: "confluent.service", operations: ["start", "restart"], configMode: "managed", controlReason: "PXE DHCP 由 Confluent 内置服务提供。可在这里启动或重启父服务；为避免中断 API 和正在进行的部署，不提供单独停止。" },
  tftp: { unit: "tftp.socket", operations: ["start", "stop", "restart"], configMode: "managed" },
  http: { unit: "httpd.service", operations: ["start", "stop", "restart"], configMode: "managed" },
  dns: { unit: "dnsmasq.service", operations: ["start", "stop", "restart"], configMode: "managed" },
  ntp: { unit: "chronyd.service", operations: ["start", "stop", "restart"], configMode: "managed" },
  rsyslog: { unit: "rsyslog.service", operations: ["start", "stop", "restart"], configMode: "managed" },
  postgresql: { unit: "confluent-ui-postgresql.service", operations: ["restart"], configMode: "protected", controlReason: "PostgreSQL 是当前管理平台依赖，只允许受控重启。" }
};

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function requireRoot() {
  if (process.getuid?.() !== 0) fail("该管理助手必须由 root 执行。");
}

function requireProfile(value) {
  const profile = String(value || "").trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,126}$/.test(profile)) fail("Profile 名称格式不正确。");
  const base = path.join(osProfileDir, profile);
  try {
    if (!statSync(base).isDirectory()) fail(`Profile ${profile} 不存在。`);
  } catch {
    fail(`Profile ${profile} 不存在。`);
  }
  return { profile, base };
}

function read(file) {
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

function command(executable, args, options = {}) {
  try {
    return { ok: true, output: String(execFileSync(executable, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], ...options }) || "").trim() };
  } catch (error) {
    return { ok: false, output: String(error.stderr || error.stdout || error.message || "").trim() };
  }
}

function requireManagedService(keyArg) {
  const key = String(keyArg || "");
  const definition = managedServices[key];
  if (!definition) fail("服务不在允许管理的白名单中。");
  return { key, definition };
}

function unitState(unit) {
  const load = command("/usr/bin/systemctl", ["show", unit, "--property=LoadState", "--value"]);
  const active = command("/usr/bin/systemctl", ["is-active", unit]);
  const enabled = command("/usr/bin/systemctl", ["is-enabled", unit]);
  return {
    unit,
    loadState: load.output || "not-found",
    activeState: active.output || "unknown",
    enabledState: enabled.output || "unknown"
  };
}

function checkResult(key, label, status, message) {
  return { key, label, status, message };
}

function dnsDhcpConflict() {
  const directory = "/etc/dnsmasq.d";
  if (!existsSync(directory)) return [];
  const files = readdirSync(directory).filter((name) => name.endsWith(".conf"));
  return files.filter((name) => /^(?!\s*#).*\b(dhcp-range|dhcp-boot|enable-tftp)\b/m.test(read(path.join(directory, name))));
}

function pxeDhcpInterfaces() {
  if (!existsSync("/sys/class/net")) return [];
  const ignored = /^(?:lo|docker\d*|podman\d*|cni\d*|cni-|veth|virbr|br-)/i;
  return readdirSync("/sys/class/net").filter((name) => !ignored.test(name) && /^[a-zA-Z0-9_.:-]{1,64}$/.test(name)).sort();
}

function configuredPxeDhcpInterfaces(availableInterfaces) {
  const matched = read("/etc/confluent/service.cfg").match(/^\s*ignorenics\s*=\s*(.*)$/im);
  const ignored = new Set(String(matched?.[1] || "").split(",").map((item) => item.trim()).filter(Boolean));
  return availableInterfaces.filter((item) => !ignored.has(item));
}

function groupAttribute(name) {
  const result = command(nodegroupattrib, ["everything", "-b", name]);
  if (!result.ok) throw new Error(result.output || `无法读取 ${name}`);
  const line = result.output.split(/\r?\n/).find((item) => item.includes(`: ${name}:`));
  return line ? line.slice(line.indexOf(`: ${name}:`) + name.length + 3).trim() : "";
}

function setGroupAttribute(name, value) {
  const result = command(nodegroupattrib, ["everything", `${name}=${value}`]);
  if (!result.ok) throw new Error(result.output || `无法写入 ${name}`);
}

function serviceCheck(keyArg) {
  const { key, definition } = requireManagedService(keyArg);
  const state = unitState(definition.unit);
  const checks = [checkResult("unit", "systemd 单元", state.loadState === "loaded" ? "passed" : "failed", state.loadState === "loaded" ? `${definition.unit} 已安装` : `${definition.unit} 未安装`)];
  let diagnosis = null;
  let remediations = [];
  if (key === "confluent") {
    checks.push(checkResult("profile-root", "Profile 目录", existsSync("/var/lib/confluent/public/os") ? "passed" : "failed", existsSync("/var/lib/confluent/public/os") ? "Profile 根目录存在" : "Profile 根目录不存在"));
    const sockets = command("/usr/sbin/ss", ["-lnt"]);
    checks.push(checkResult("api", "Confluent API", /:4005\s/.test(sockets.output) ? "passed" : "failed", /:4005\s/.test(sockets.output) ? "本机 4005 API 正在监听" : "本机 4005 API 未监听"));
  } else if (key === "pxe-dhcp") {
    const sockets = command("/usr/sbin/ss", ["-lnup"]);
    const availableInterfaces = pxeDhcpInterfaces();
    const selectedInterfaces = configuredPxeDhcpInterfaces(availableInterfaces);
    checks.push(checkResult("interfaces", "PXE 响应网卡", selectedInterfaces.length ? "passed" : "failed", selectedInterfaces.length ? `Confluent 将在 ${selectedInterfaces.join("、")} 响应 PXE` : "没有可用于 PXE 的响应网卡"));
    const localConflicts = dnsDhcpConflict();
    const dhcpdActive = unitState("dhcpd.service").activeState === "active";
    const conflictMessages = [...localConflicts.map((item) => `dnsmasq/${item}`), ...(dhcpdActive ? ["dhcpd.service"] : [])];
    checks.push(checkResult("dhcp-conflict", "本机 DHCP 冲突", conflictMessages.length ? "failed" : "passed", conflictMessages.length ? `发现可能争用 DHCP 端口的服务：${conflictMessages.join("、")}` : "未发现本机独立 DHCP 服务冲突"));
    for (const port of [67, 4011]) checks.push(checkResult(`udp-${port}`, `UDP ${port}`, new RegExp(`:${port}\\s`).test(sockets.output) ? "passed" : "failed", new RegExp(`:${port}\\s`).test(sockets.output) ? "Confluent 正在监听" : "Confluent 未监听该 PXE 端口"));
    for (const port of [1900, 547]) checks.push(checkResult(`udp-${port}`, `UDP ${port}`, new RegExp(`:${port}\\s`).test(sockets.output) ? "passed" : "warning", new RegExp(`:${port}\\s`).test(sockets.output) ? "Confluent 正在监听" : "当前未监听；仅影响对应的发现或 IPv6 场景"));
    if (conflictMessages.length) {
      diagnosis = {
        title: "PXE DHCP 存在本机端口冲突",
        cause: `${conflictMessages.join("、")} 可能与 Confluent 同时响应 DHCP。`,
        impact: "新节点可能获取错误的启动参数、IP 地址或安装源，导致 PXE 启动不稳定。",
        recommendation: "先停用独立 DHCP/TFTP 配置，再由 Confluent 统一响应 PXE。外部网络 DHCP 如必须保留，应改为仅提供经过规划的固定租约。"
      };
    } else if (state.activeState !== "active") {
      diagnosis = {
        title: "Confluent PXE DHCP 尚未启动",
        cause: "Confluent 父服务当前未运行。",
        impact: "新节点无法从管理节点获取 PXE 引导参数。",
        recommendation: "先完成 PXE DHCP 初始化配置，再执行启动操作。"
      };
    }
    return { success: true, key, ...state, configMode: definition.configMode, operations: definition.operations, controlReason: definition.controlReason || "", availableInterfaces, configuredInterfaces: selectedInterfaces, checks, diagnosis, remediations };
  } else if (key === "tftp") {
    checks.push(checkResult("binary", "TFTP 程序", existsSync("/usr/sbin/in.tftpd") ? "passed" : "failed", existsSync("/usr/sbin/in.tftpd") ? "in.tftpd 已安装" : "in.tftpd 未安装"));
    checks.push(checkResult("root", "TFTP 根目录", existsSync("/var/lib/tftpboot") ? "passed" : "failed", existsSync("/var/lib/tftpboot") ? "/var/lib/tftpboot 可用" : "/var/lib/tftpboot 不存在"));
  } else if (key === "http") {
    const syntax = command("/usr/sbin/httpd", ["-t"]);
    checks.push(checkResult("syntax", "Apache 配置语法", syntax.ok ? "passed" : "failed", syntax.ok ? "配置语法正确" : syntax.output || "配置语法错误"));
    const profiles = existsSync("/var/lib/confluent/public/os") ? readdirSync("/var/lib/confluent/public/os").filter((name) => existsSync(path.join("/var/lib/confluent/public/os", name, "profile.yaml"))) : [];
    const profileUrl = profiles[0] ? `https://127.0.0.1/confluent-public/os/${profiles[0]}/profile.yaml` : "https://127.0.0.1/confluent-public/";
    checks.push(checkResult("https", "HTTPS 内容分发", command("/usr/bin/curl", ["-kfsS", "--max-time", "4", profileUrl]).ok ? "passed" : "warning", profiles[0] ? `已检查 ${profiles[0]}/profile.yaml` : "没有可用于下载检查的 Profile"));
  } else if (key === "dns") {
    const syntax = command("/usr/sbin/dnsmasq", ["--test"]);
    const conflicts = dnsDhcpConflict();
    const sockets = command("/usr/sbin/ss", ["-lntup"]);
    const listening = /:53\s/.test(sockets.output);
    checks.push(checkResult("syntax", "dnsmasq 配置语法", syntax.ok ? "passed" : "failed", syntax.ok ? "配置语法正确" : syntax.output || "配置语法错误"));
    checks.push(checkResult("dhcp-conflict", "DHCP 端口冲突", conflicts.length ? "failed" : "passed", conflicts.length ? `以下配置同时启用了 DHCP/TFTP，可能与 Confluent 冲突：${conflicts.join("、")}` : "未发现 dnsmasq DHCP/TFTP 指令"));
    checks.push(checkResult("runtime", "DNS 监听状态", state.activeState === "active" && listening ? "passed" : "failed", state.activeState === "active" && listening ? "DNS 正在监听 53 端口" : "dnsmasq 未正常运行或未监听 53 端口"));
    if (conflicts.length) {
      diagnosis = {
        title: "DNS 配置与 Confluent PXE 冲突",
        cause: `${conflicts.join("、")} 仍在配置 DHCP/TFTP；Confluent 已经负责这些 PXE 服务。`,
        impact: "直接启动 dnsmasq 会争用 PXE 端口，可能导致新节点无法获取地址或无法下载引导文件。",
        recommendation: "先备份并停用冲突文件，再校验 dnsmasq 配置并启动 DNS。PXE DHCP/TFTP 继续由 Confluent 提供。"
      };
      remediations = [{
        id: "disable-dhcp-conflicts",
        title: "一键修复并启动 DNS",
        description: "自动备份冲突文件、停用其中的 DHCP/TFTP 配置、校验 DNS 配置并启动服务；失败会自动恢复。",
        steps: [`备份 ${conflicts.join("、")}`, "停用冲突的 DHCP/TFTP 配置", "校验 dnsmasq 配置语法", "启动 DNS 并重新检查"]
      }];
    } else if (state.activeState !== "active" || !listening) {
      diagnosis = {
        title: "DNS 服务未正常运行",
        cause: "未发现 PXE 配置冲突，但 dnsmasq 当前未正常监听 53 端口。",
        impact: "节点仍可通过 Confluent PXE 安装，但集群主机名解析和后续运维会受到影响。",
        recommendation: "打开配置检查查看 systemd 和语法结果；确认无失败项后再启动 DNS。"
      };
    }
  } else if (key === "ntp") {
    const syntax = command("/usr/sbin/chronyd", ["-p"]);
    checks.push(checkResult("syntax", "Chrony 配置语法", syntax.ok ? "passed" : "failed", syntax.ok ? "配置语法正确" : syntax.output || "配置语法错误"));
    const tracking = command("/usr/bin/chronyc", ["tracking"]);
    checks.push(checkResult("sync", "时间同步状态", tracking.ok ? "passed" : "warning", tracking.ok ? "Chrony 已返回同步状态" : tracking.output || "暂时无法读取同步状态"));
  } else if (key === "rsyslog") {
    const syntax = command("/usr/sbin/rsyslogd", ["-N1"]);
    checks.push(checkResult("syntax", "rsyslog 配置语法", syntax.ok ? "passed" : "failed", syntax.ok ? "配置语法正确" : syntax.output || "配置语法错误"));
    checks.push(checkResult("storage", "集中日志目录", existsSync("/var/log/confluent-nodes") ? "passed" : "warning", existsSync("/var/log/confluent-nodes") ? "集中日志目录存在" : "集中日志目录不存在"));
  } else if (key === "postgresql") {
    const database = command("/usr/bin/podman", ["inspect", "--format", "{{.State.Health.Status}}", "confluent-ui-postgres"]);
    checks.push(checkResult("container", "数据库容器", database.ok && database.output === "healthy" ? "passed" : "warning", database.output || "容器状态不可用"));
  }
  return { success: true, key, ...state, configMode: definition.configMode, operations: definition.operations, controlReason: definition.controlReason || "", checks, diagnosis, remediations };
}

function controlService(keyArg, operationArg) {
  const { key, definition } = requireManagedService(keyArg);
  const operation = String(operationArg || "");
  if (!definition.operations.includes(operation)) fail(definition.controlReason || "该服务不支持此操作。");
  if (key === "dns" && operation !== "stop") {
    const conflicts = dnsDhcpConflict();
    if (conflicts.length && unitState("confluent.service").activeState === "active") fail(`DNS 启动已阻止：${conflicts.join("、")} 同时包含 DHCP/TFTP 指令，会与 Confluent 端口冲突。`);
  }
  const executed = command("/usr/bin/systemctl", [operation, definition.unit], { timeout: 25_000 });
  if (!executed.ok) fail(executed.output || "systemd 服务操作失败。");
  return { success: true, key, operation, ...unitState(definition.unit) };
}

function remediateService(keyArg, remediationArg) {
  const { key } = requireManagedService(keyArg);
  const remediation = String(remediationArg || "");
  if (key !== "dns" || remediation !== "disable-dhcp-conflicts") fail("该自动修复方案不在允许执行的白名单中。");
  const conflicts = dnsDhcpConflict();
  const before = unitState("dnsmasq.service");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = path.join(backupRoot, `service-dns-remediation-${stamp}`);
  const disabledDirectory = "/etc/dnsmasq.d/confluent-ui-disabled";
  const moved = [];
  mkdirSync(backup, { recursive: true, mode: 0o700 });
  mkdirSync(disabledDirectory, { recursive: true, mode: 0o700 });
  try {
    for (const filename of conflicts) {
      const source = path.join("/etc/dnsmasq.d", filename);
      const disabled = path.join(disabledDirectory, `${filename}.${stamp}.disabled`);
      copyFileSync(source, path.join(backup, filename));
      renameSync(source, disabled);
      moved.push({ filename, source, disabled });
    }
    const syntax = command("/usr/sbin/dnsmasq", ["--test"]);
    if (!syntax.ok) throw new Error(syntax.output || "dnsmasq 配置语法错误");
    const started = command("/usr/bin/systemctl", ["enable", "--now", "dnsmasq.service"], { timeout: 25_000 });
    if (!started.ok) throw new Error(started.output || "DNS 服务启动失败");
    const checked = serviceCheck("dns");
    const failedChecks = checked.checks.filter((item) => item.status === "failed");
    if (failedChecks.length) throw new Error(failedChecks.map((item) => item.message).join("；"));
    return { success: true, key, remediation, backup, disabledFiles: moved.map((item) => item.filename), ...unitState("dnsmasq.service"), checks: checked.checks };
  } catch (error) {
    if (before.activeState !== "active") command("/usr/bin/systemctl", ["stop", "dnsmasq.service"], { timeout: 25_000 });
    for (const item of moved.reverse()) if (existsSync(item.disabled)) renameSync(item.disabled, item.source);
    if (before.activeState === "active") command("/usr/bin/systemctl", ["restart", "dnsmasq.service"], { timeout: 25_000 });
    fail(`DNS 自动修复失败，已恢复冲突配置：${String(error.message || error)}`);
  }
}

function atomicWrite(file, content) {
  const metadata = existsSync(file) ? statSync(file) : { uid: 0, gid: 0 };
  const temp = `${file}.confluent-ui-${process.pid}`;
  writeFileSync(temp, content, { mode: 0o644 });
  renameSync(temp, file);
  chownSync(file, metadata.uid, metadata.gid);
  chmodSync(file, 0o644);
}

function requireSafePath(value, label) {
  const candidate = String(value || "");
  if (!/^\/[a-zA-Z0-9_./-]{1,511}$/.test(candidate) || candidate.split("/").includes("..")) fail(`${label}格式不正确。`);
  return path.normalize(candidate);
}

function requireServerPath(value, label) {
  const candidate = String(value || "");
  if (!path.isAbsolute(candidate) || candidate.length > 4096 || candidate.includes("\0") || candidate.split(path.sep).includes("..")) fail(`${label}格式不正确。`);
  return path.normalize(candidate);
}

function canonicalIsoRoots() {
  return [...new Set([...isoScanRoots,...isoBrowserRoots].flatMap((root) => {
    try { return [realpathSync(root)]; } catch { return []; }
  }))];
}

function isWithinRoot(target, root) {
  return root === path.parse(root).root ? target.startsWith(root) : target === root || target.startsWith(root + path.sep);
}

function requireBrowseDirectory(value) {
  const requested = requireServerPath(value,"服务器目录路径");
  let target;
  try { target = realpathSync(requested); } catch { fail("服务器目录不存在或不可读取。"); }
  const roots = isoBrowserRoots.flatMap((root) => { try { return [realpathSync(root)]; } catch { return []; } });
  if (!roots.some((root) => isWithinRoot(target,root))) fail("服务器目录不在管理员允许浏览的范围中。");
  if (!statSync(target).isDirectory()) fail("选择的服务器路径不是目录。");
  return { target,roots };
}

function isoBrowserList(targetArg) {
  const { target,roots } = requireBrowseDirectory(targetArg);
  const hiddenAtRoot = new Set(["dev","proc","run","sys","root","lost+found"]);
  const entries = [];
  let children = [];
  try { children = readdirSync(target,{ withFileTypes:true }); } catch { fail("服务器目录没有读取权限。"); }
  for (const entry of children) {
    if (entries.length >= 500 || entry.isSymbolicLink() || entry.name.startsWith(".")) continue;
    if (target === path.parse(target).root && hiddenAtRoot.has(entry.name)) continue;
    const child = path.join(target,entry.name);
    if (entry.isDirectory()) {
      let resolved;
      try { resolved = realpathSync(child); } catch { continue; }
      if (!roots.some((root) => isWithinRoot(resolved,root))) continue;
      entries.push({ path:resolved,name:entry.name,type:"directory",size:0,modifiedAt:"" });
      continue;
    }
    if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== ".iso") continue;
    let info;
    try { info = statSync(child); } catch { continue; }
    entries.push({ path:child,name:entry.name,type:"iso",size:info.size,modifiedAt:info.mtime.toISOString() });
  }
  entries.sort((left,right) => left.type === right.type ? left.name.localeCompare(right.name,"zh-CN",{ numeric:true }) : left.type === "directory" ? -1 : 1);
  const parentCandidate = path.dirname(target);
  const parent = parentCandidate !== target && roots.some((root) => isWithinRoot(parentCandidate,root)) ? parentCandidate : null;
  return { success:true,directory:target,parent,entries };
}

function requireIsoFile(value) {
  const requested = requireServerPath(value,"ISO 文件路径");
  if (!requested.toLowerCase().endsWith(".iso")) fail("请选择 ISO 文件。");
  let target;
  try { target = realpathSync(requested); } catch { fail("ISO 文件不存在或不可读取。"); }
  const roots = canonicalIsoRoots();
  if (!roots.some((root) => isWithinRoot(target,root))) fail("ISO 文件不在管理员允许导入的目录中。");
  if (!statSync(target).isFile()) fail("ISO 路径不是普通文件。");
  return target;
}

function isoImportCheck(targetArg) {
  const isoPath = requireIsoFile(targetArg);
  const info = statSync(isoPath);
  const executed = spawnSync(osdeploy,["importcheck",isoPath],{ encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:110_000 });
  const checked = parseOsdeployImportCheck(executed);
  const errors = [...checked.errors];
  if (!checked.ok && !errors.length) errors.push(String(executed.error?.message || checked.output || "osdeploy 无法识别该 ISO。").trim());
  const { targetDirectory,detectedDistribution,detectedCategory } = checked;
  if (!detectedDistribution) errors.push("未能从 ISO 识别发行版名称。");
  const filesystem = statfsSync("/var/lib/confluent");
  const availableBytes = Number(filesystem.bavail) * Number(filesystem.bsize);
  const requiredBytes = Math.ceil(info.size * 1.5);
  if (availableBytes < requiredBytes) errors.push("Confluent 数据目录空间不足，至少需要 " + requiredBytes + " 字节。");
  const warnings = info.size < 128 * 1024 * 1024 ? ["ISO 文件小于 128 MiB，请确认不是网络引导小镜像或损坏文件。"] : [];
  return { success:true,ready:errors.length === 0,isoPath,isoName:path.basename(isoPath),isoSize:info.size,detectedDistribution,detectedCategory,targetDirectory,availableBytes,requiredBytes,errors,warnings,confirmText:detectedDistribution };
}

function isoImportStart(manifestArg) {
  if (!/^[0-9a-f-]{36}$/.test(String(manifestArg || ""))) fail("ISO 导入清单标识格式不正确。");
  const manifestPath = path.join(isoImportManifestDir,String(manifestArg) + ".json");
  if (!existsSync(manifestPath) || statSync(manifestPath).size > 64 * 1024) fail("ISO 导入清单不存在或文件过大。");
  let manifest;
  try { manifest = JSON.parse(readFileSync(manifestPath,"utf8")); } catch { fail("ISO 导入清单格式不正确。"); }
  if (manifest.manifestId !== manifestArg || !/^[0-9a-f-]{36}$/.test(String(manifest.jobId || ""))) fail("ISO 导入清单内容不正确。");
  manifest.isoPath = requireIsoFile(manifest.isoPath);
  const checked = isoImportCheck(manifest.isoPath);
  if (!checked.ready) fail(checked.errors.join("；") || "ISO 预检未通过。");
  if (manifest.customName && !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(String(manifest.customName))) fail("自定义发行版名称格式不正确。");
  writeFileSync(manifestPath,JSON.stringify(manifest,null,2) + "\n",{ mode:0o600 });
  const statePath = path.join(isoImportManifestDir,String(manifest.jobId) + ".state.json");
  if (existsSync(statePath)) {
    try {
      const current = JSON.parse(readFileSync(statePath,"utf8"));
      if (["queued","running"].includes(current.status)) fail("该 ISO 导入任务已经在执行。");
    } catch { /* 无效旧状态由新任务覆盖 */ }
  }
  writeFileSync(statePath,JSON.stringify({ success:true,jobId:manifest.jobId,status:"queued",progress:1,message:"正在启动 osdeploy 导入任务。",profiles:[] },null,2) + "\n",{ mode:0o640 });
  const child = spawn("/usr/bin/node",[isoImportRunner,manifestPath,statePath],{ detached:true,stdio:"ignore",env:process.env });
  child.unref();
  return { success:true,jobId:manifest.jobId,status:"queued",progress:1,message:"ISO 导入任务已进入后台执行。",profiles:[] };
}

function isoImportStatus(jobArg) {
  if (!/^[0-9a-f-]{36}$/.test(String(jobArg || ""))) fail("ISO 导入任务标识格式不正确。");
  const statePath = path.join(isoImportManifestDir,String(jobArg) + ".state.json");
  if (!existsSync(statePath) || statSync(statePath).size > 256 * 1024) fail("ISO 导入任务状态不存在。");
  let state;
  try { state = JSON.parse(readFileSync(statePath,"utf8")); } catch { fail("ISO 导入任务状态无法识别。"); }
  if (state.jobId !== jobArg || !["queued","running","completed","failed"].includes(state.status)) fail("ISO 导入任务状态内容不正确。");
  return { success:true,jobId:String(jobArg),status:state.status,progress:Number(state.progress || 0),message:String(state.message || ""),profiles:Array.isArray(state.profiles) ? state.profiles.map(String) : [],startedAt:state.startedAt,finishedAt:state.finishedAt };
}

function requireConfigList(value, label, allowEmpty = true) {
  if (!Array.isArray(value) || value.length > 32 || (!allowEmpty && value.length === 0)) fail(`${label}格式不正确。`);
  const result = value.map((item) => String(item || "").trim());
  if (result.some((item) => !item || !/^[a-zA-Z0-9_.:/-]{1,255}$/.test(item))) fail(`${label}包含不支持的字符。`);
  return result;
}

function applyPxeDhcpConfig(manifest, definition) {
  const availableInterfaces = pxeDhcpInterfaces();
  let config;
  try { config = validatePxeDhcpConfig(manifest.config, availableInterfaces); }
  catch (error) { fail(String(error.message || error)); }

  const conflicts = dnsDhcpConflict();
  if (unitState("dhcpd.service").activeState === "active") conflicts.push("dhcpd.service");
  if (conflicts.length) fail(`检测到本机 DHCP 冲突：${conflicts.join("、")}。请先停用冲突服务，再应用 PXE DHCP 配置。`);

  const target = "/etc/confluent/service.cfg";
  const existed = existsSync(target);
  const previousContent = read(target);
  const previousState = unitState(definition.unit);
  const previousAttributes = {
    "deployment.useinsecureprotocols": groupAttribute("deployment.useinsecureprotocols"),
    "dns.servers": groupAttribute("dns.servers"),
    "net.ipv4_gateway": groupAttribute("net.ipv4_gateway")
  };
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = path.join(backupRoot, `service-pxe-dhcp-${stamp}`);
  mkdirSync(backup, { recursive: true, mode: 0o700 });
  if (existed) copyFileSync(target, path.join(backup, "service.cfg"));
  writeFileSync(path.join(backup, "everything-attributes.json"), `${JSON.stringify(previousAttributes, null, 2)}\n`, { mode: 0o600 });

  try {
    mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
    atomicWrite(target, buildPxeDhcpServiceConfig(previousContent, config.interfaces, availableInterfaces));
    setGroupAttribute("deployment.useinsecureprotocols", config.enableLegacyPxe ? "firmware" : "");
    if (config.dnsServers.length) setGroupAttribute("dns.servers", config.dnsServers.join(","));
    if (config.defaultGateway) setGroupAttribute("net.ipv4_gateway", config.defaultGateway);

    if (config.initializeTftp) {
      const initialized = command(osdeploy, ["initialize", "-p"], { timeout: 120_000 });
      if (!initialized.ok) throw new Error(initialized.output || "Confluent PXE/TFTP 内容初始化失败");
      const tftp = command("/usr/bin/systemctl", ["enable", "--now", "tftp.socket"], { timeout: 25_000 });
      if (!tftp.ok) throw new Error(tftp.output || "TFTP 服务启用失败");
    }

    const enabled = command("/usr/bin/systemctl", ["enable", definition.unit], { timeout: 25_000 });
    if (!enabled.ok) throw new Error(enabled.output || "Confluent 开机启动配置失败");
    const operation = previousState.activeState === "active" ? "restart" : "start";
    const operated = command("/usr/bin/systemctl", [operation, definition.unit], { timeout: 25_000 });
    if (!operated.ok) throw new Error(operated.output || `Confluent ${operation === "restart" ? "重启" : "启动"}失败`);
    command("/usr/bin/sleep", ["2"]);
    const checked = serviceCheck("pxe-dhcp");
    const failedChecks = checked.checks.filter((item) => item.status === "failed");
    if (failedChecks.length) throw new Error(failedChecks.map((item) => item.message).join("；"));
    process.stdout.write(JSON.stringify({ success: true, key: "pxe-dhcp", version: manifest.version, configMode: "managed", backup, restarted: previousState.activeState === "active", interfaces: config.interfaces, checks: checked.checks }));
  } catch (error) {
    if (existed) atomicWrite(target, previousContent); else if (existsSync(target)) unlinkSync(target);
    for (const [name, value] of Object.entries(previousAttributes)) {
      try { setGroupAttribute(name, value); } catch { /* 继续恢复其余属性 */ }
    }
    if (previousState.activeState === "active") command("/usr/bin/systemctl", ["restart", definition.unit], { timeout: 25_000 });
    else command("/usr/bin/systemctl", ["stop", definition.unit], { timeout: 25_000 });
    fail(`PXE DHCP 配置应用失败，已恢复原配置：${String(error.message || error)}`);
  }
}

function applyServiceConfig(manifestArg) {
  if (!/^[0-9a-f-]{36}$/.test(String(manifestArg || ""))) fail("服务配置清单标识格式不正确。");
  const manifestPath = path.join(serviceConfigManifestDir, `${manifestArg}.json`);
  if (!existsSync(manifestPath) || statSync(manifestPath).size > 256 * 1024) fail("服务配置清单不存在或文件过大。");
  let manifest;
  try { manifest = JSON.parse(readFileSync(manifestPath, "utf8")); } catch { fail("服务配置清单格式不正确。"); }
  const { key, definition } = requireManagedService(manifest.key);
  if (!Number.isInteger(manifest.version) || manifest.version < 1 || !manifest.config || typeof manifest.config !== "object" || Array.isArray(manifest.config)) fail("服务配置清单内容不正确。");
  if (definition.configMode === "protected") fail("平台内部服务不允许通过页面修改配置。");
  if (key === "pxe-dhcp") {
    applyPxeDhcpConfig(manifest, definition);
    return;
  }
  if (definition.configMode === "policy") {
    const checked = serviceCheck(key);
    const failedChecks = checked.checks.filter((item) => item.status === "failed");
    if (failedChecks.length) fail(failedChecks.map((item) => item.message).join("；"));
    process.stdout.write(JSON.stringify({ success: true, key, version: manifest.version, configMode: "policy", backup: "", restarted: false, checks: checked.checks }));
    return;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = path.join(backupRoot, `service-${key}-${stamp}`);
  mkdirSync(backup, { recursive: true, mode: 0o700 });
  let target = "";
  let content = "";
  if (key === "ntp") {
    target = "/etc/chrony.conf";
    const servers = requireConfigList(manifest.config.servers, "上游时间服务器", false);
    const networks = requireConfigList(manifest.config.allowNetworks, "允许同步网段");
    const block = [...servers.map((server) => `server ${server} iburst`), ...networks.map((network) => `allow ${network}`)].join("\n");
    content = upsertManagedBlock(read(target), "SERVICE-NTP", block);
  } else if (key === "rsyslog") {
    target = "/etc/rsyslog.d/10-confluent-ui-receiver.conf";
    const transport = String(manifest.config.transport || "");
    const port = Number(manifest.config.listenPort);
    const storage = requireSafePath(manifest.config.storagePath, "集中日志目录");
    if (!['tcp', 'udp', 'both'].includes(transport) || !Number.isInteger(port) || port < 1 || port > 65535) fail("rsyslog 协议或端口不正确。");
    mkdirSync(storage, { recursive: true, mode: 0o750 });
    const inputs = [];
    if (transport === "tcp" || transport === "both") inputs.push(`module(load="imtcp")\ninput(type="imtcp" port="${port}" ruleset="ConfluentRemote")`);
    if (transport === "udp" || transport === "both") inputs.push(`module(load="imudp")\ninput(type="imudp" port="${port}" ruleset="ConfluentRemote")`);
    content = `${inputs.join("\n")}\n\ntemplate(name="ConfluentRemoteFile" type="string" string="${storage}/%HOSTNAME%/%PROGRAMNAME%.log")\nruleset(name="ConfluentRemote") {\n  action(type="omfile" dynaFile="ConfluentRemoteFile" createDirs="on" dirCreateMode="0750" fileCreateMode="0640")\n  stop\n}\n`;
  } else if (key === "dns") {
    target = "/etc/dnsmasq.d/10-confluent-ui-dns.conf";
    const domain = String(manifest.config.localDomain || "").trim();
    const forwarders = requireConfigList(manifest.config.forwarders, "上游 DNS", false);
    const addresses = requireConfigList(manifest.config.listenAddresses, "监听地址");
    if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/.test(domain)) fail("集群域名格式不正确。");
    content = [`domain=${domain}`, `local=/${domain}/`, "expand-hosts", "addn-hosts=/etc/hosts", ...forwarders.map((item) => `server=${item}`), ...addresses.map((item) => `listen-address=${item}`)].join("\n") + "\n";
  } else if (key === "tftp") {
    const rootPath = requireSafePath(manifest.config.rootPath, "TFTP 根目录");
    mkdirSync(rootPath, { recursive: true, mode: 0o755 });
    target = "/etc/systemd/system/tftp.service.d/10-confluent-ui.conf";
    mkdirSync(path.dirname(target), { recursive: true, mode: 0o755 });
    content = `[Service]\nExecStart=\nExecStart=/usr/sbin/in.tftpd -s ${rootPath}\n`;
  } else if (key === "http") {
    const documentRoot = requireSafePath(manifest.config.documentRoot, "安装内容目录");
    const port = Number(manifest.config.listenPort);
    if (!Number.isInteger(port) || port < 1 || port > 65535) fail("HTTP 监听端口不正确。");
    target = "/etc/httpd/conf.d/zz-confluent-ui-content.conf";
    content = `${port === 80 ? "" : `Listen ${port}\n`}Alias /confluent-public "${documentRoot}"\n<Directory "${documentRoot}">\n  Options FollowSymLinks\n  AllowOverride None\n  Require all granted\n</Directory>\n`;
  } else {
    fail("该服务配置暂不支持应用到系统。");
  }

  const existed = existsSync(target);
  const backupFile = path.join(backup, path.basename(target));
  if (existed) copyFileSync(target, backupFile);
  try {
    atomicWrite(target, content);
    if (key === "tftp") {
      const reload = command("/usr/bin/systemctl", ["daemon-reload"]);
      if (!reload.ok) throw new Error(reload.output || "systemd 配置重载失败");
    }
    const check = serviceCheck(key);
    const failedChecks = check.checks.filter((item) => item.status === "failed" && item.key !== "unit" && item.key !== "dhcp-conflict");
    if (failedChecks.length) throw new Error(failedChecks.map((item) => item.message).join("；"));
    const wasActive = unitState(definition.unit).activeState === "active";
    if (wasActive) {
      const restarted = command("/usr/bin/systemctl", ["restart", definition.unit], { timeout: 25_000 });
      if (!restarted.ok) throw new Error(restarted.output || "配置已写入，但服务重启失败");
    }
    process.stdout.write(JSON.stringify({ success: true, key, version: manifest.version, configMode: "managed", backup, restarted: wasActive, checks: serviceCheck(key).checks }));
  } catch (error) {
    if (existed) copyFileSync(backupFile, target); else if (existsSync(target)) unlinkSync(target);
    if (key === "tftp") command("/usr/bin/systemctl", ["daemon-reload"]);
    fail(`配置应用失败，已恢复原文件：${String(error.message || error)}`);
  }
}

function applyBaseline(profileArg) {
  const { profile, base } = requireProfile(profileArg);
  const syncfilesPath = path.join(base, "syncfiles");
  const firstbootPath = path.join(base, "scripts", "firstboot.custom");
  const receiverPath = "/etc/rsyslog.d/10-confluent-ui-receiver.conf";
  const generated = buildProfileBaselineFiles({
    syncfiles: read(syncfilesPath),
    firstbootCustom: read(firstbootPath)
  });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = path.join(backupRoot, `${profile}-${stamp}`);
  mkdirSync(backup, { recursive: true, mode: 0o700 });
  for (const [source, target] of [[syncfilesPath, "syncfiles"], [firstbootPath, "firstboot.custom"], [receiverPath, "10-confluent-ui-receiver.conf"]]) {
    if (existsSync(source)) copyFileSync(source, path.join(backup, target));
  }
  atomicWrite(syncfilesPath, generated.syncfiles);
  atomicWrite(firstbootPath, generated.firstbootCustom);
  atomicWrite(receiverPath, `module(load="imtcp")\ninput(type="imtcp" port="514" ruleset="ConfluentRemote")\n\ntemplate(name="ConfluentRemoteFile" type="string" string="/var/log/confluent-nodes/%HOSTNAME%/%PROGRAMNAME%.log")\nruleset(name="ConfluentRemote") {\n  action(type="omfile" dynaFile="ConfluentRemoteFile" createDirs="on" dirCreateMode="0750" fileCreateMode="0640" fileOwner="root" fileGroup="confluent")\n  stop\n}\n`);
  try {
    execFileSync("/usr/sbin/rsyslogd", ["-N1"], { stdio: "pipe" });
    execFileSync("/usr/bin/systemctl", ["restart", "rsyslog.service"], { stdio: "pipe" });
  } catch (error) {
    fail(`rsyslog 配置未通过验证：${String(error.stderr || error.message).trim()}`);
  }
  process.stdout.write(JSON.stringify({ success: true, profile, backup }));
}

function requireTargetNodes(value, slug) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 5000) fail(`脚本 ${slug} 的节点白名单格式不正确。`);
  const nodes = Array.from(new Set(value.map((item) => String(item || "").trim()).filter(Boolean))).sort();
  if (nodes.some((node) => !/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,62}$/.test(node))) fail(`脚本 ${slug} 的节点白名单包含非法主机名。`);
  return nodes;
}

function escapeCasePattern(value) {
  return String(value).replace(/([\\*?\[\]])/g, "\\$1");
}

function guardedScriptContent(item, content, nodes) {
  if (!nodes.length) return content;
  const checksum = createHash("sha256").update(content).digest("hex").slice(0, 16).toUpperCase();
  const delimiter = `__CONFLUENT_UI_SCRIPT_${checksum}__`;
  const interpreter = item.language === "python" ? "/usr/bin/env python3" : "/bin/bash";
  const patterns = nodes.map(escapeCasePattern).join("|");
  return `#!/bin/bash
set -euo pipefail

confluent_ui_node="\${CONFLUENT_NODE:-\${confluent_node:-\${NODENAME:-\${nodename:-}}}}"
if [ -z "$confluent_ui_node" ]; then
  for confluent_ui_info in /etc/confluent/confluent.info /var/lib/confluent/confluent.info /run/confluent/confluent.info; do
    if [ -r "$confluent_ui_info" ]; then
      confluent_ui_node="$(awk -F'[:= ]+' 'tolower($1) ~ /^(node|nodename|name|hostname)$/ {print $NF; exit}' "$confluent_ui_info")"
      [ -n "$confluent_ui_node" ] && break
    fi
  done
fi
if [ -z "$confluent_ui_node" ]; then
  confluent_ui_node="$(hostname -s 2>/dev/null || hostname 2>/dev/null || true)"
fi

case "$confluent_ui_node" in
  ${patterns}) ;;
  *) echo "confluent-ui: skip ${item.slug} for node \${confluent_ui_node:-unknown}" >&2; exit 0 ;;
esac

confluent_ui_tmp="$(mktemp "/tmp/confluent-ui-${item.slug}.XXXXXX")"
trap 'rm -f "$confluent_ui_tmp"' EXIT
cat > "$confluent_ui_tmp" <<'${delimiter}'
${content.endsWith("\n") ? content : `${content}\n`}${delimiter}
chmod 700 "$confluent_ui_tmp"
exec ${interpreter} "$confluent_ui_tmp" "$@"
`;
}

function materializeScripts(manifestArg) {
  if (!/^[0-9a-f-]{36}$/.test(String(manifestArg || ""))) fail("物化清单标识格式不正确。");
  const manifestPath = path.join(materializeDir, `${manifestArg}.json`);
  if (!existsSync(manifestPath) || statSync(manifestPath).size > 5 * 1024 * 1024) fail("物化清单不存在或文件过大。");
  let manifest;
  try { manifest = JSON.parse(readFileSync(manifestPath, "utf8")); } catch { fail("物化清单格式不正确。"); }
  const { profile: sourceProfile, base: sourceBase } = requireProfile(manifest.sourceProfile);
  const profile = String(manifest.deploymentProfile || "").trim();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,71}$/.test(profile)) fail("生成的部署 Profile 名称格式不正确或超过 72 个字符。");
  if (profile === sourceProfile) fail("部署 Profile 不能覆盖基础系统镜像 Profile。");
  if (!["kickstart", "autoinstall", "weasel"].includes(manifest.installerType)) fail("该安装器类型尚未提供经过验证的 Profile 发布器。");
  if (!Array.isArray(manifest.scripts) || manifest.scripts.length > 200) fail("物化清单中的脚本数量不正确。");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const backup = path.join(backupRoot, `${profile}-${stamp}`);
  const targetBase = path.join(osProfileDir, profile);
  const temporaryBase = path.join(osProfileDir, `.confluent-ui-${profile}-${process.pid}`);
  const sourcePrivate = path.join(privateProfileDir, sourceProfile);
  const targetPrivate = path.join(privateProfileDir, profile);
  const temporaryPrivate = path.join(privateProfileDir, `.confluent-ui-${profile}-${process.pid}`);
  const hadTarget = existsSync(targetBase);
  const hadPrivateTarget = existsSync(targetPrivate);
  rmSync(temporaryBase, { recursive: true, force: true });
  rmSync(temporaryPrivate, { recursive: true, force: true });
  mkdirSync(backupRoot, { recursive: true, mode: 0o700 });
  if (hadTarget || hadPrivateTarget) mkdirSync(backup, { recursive: true, mode: 0o700 });
  if (hadTarget) cpSync(targetBase, path.join(backup, "public"), { recursive: true, preserveTimestamps: true });
  if (hadPrivateTarget) cpSync(targetPrivate, path.join(backup, "private"), { recursive: true, preserveTimestamps: true });
  cpSync(sourceBase, temporaryBase, { recursive: true, preserveTimestamps: true });
  if (existsSync(sourcePrivate)) cpSync(sourcePrivate, temporaryPrivate, { recursive: true, preserveTimestamps: true });
  const base = temporaryBase;
  const stageDirectories = { pre: "pre.d", post: "post.d", firstboot: "firstboot.d" };
  const desired = new Set();
  const syncFiles = Array.isArray(manifest.syncFiles) ? manifest.syncFiles : [];
  if (syncFiles.length > 200 || syncFiles.some((file) => !/^\/[a-zA-Z0-9_./-]{1,255}$/.test(String(file)))) fail("同步文件列表格式不正确。");
  const syncfilesPath = path.join(base, "syncfiles");
  atomicWrite(syncfilesPath, upsertManagedBlock(read(syncfilesPath), "TEMPLATE-SYNCFILES", syncFiles.join("\n")));

  const timezone = String(manifest.timezone || "");
  if (!/^[A-Za-z_+-]+(?:\/[A-Za-z0-9_+.-]+)+$/.test(timezone)) fail("模板时区格式不正确。");
  const partitioning = String(manifest.partitioning || "").trim();
  const packages = Array.isArray(manifest.packages) ? manifest.packages.map(String).filter(Boolean) : [];
  const services = Array.isArray(manifest.services) ? manifest.services.map(String).filter(Boolean) : [];
  const customConfig = String(manifest.customConfig || "").trim();
  if (!partitioning || packages.length === 0 || packages.length > 2000) fail("模板分区或软件包配置不完整。");
  if (services.length > 200 || services.some((item) => !/^[a-zA-Z0-9@_.-]{1,128}$/.test(item))) fail("模板服务列表格式不正确。");
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:password|passwd|secret|token)\s*[=:]\s*\S+/i.test(customConfig)) fail("模板补充配置疑似包含敏感信息。");

  if (["kickstart", "weasel"].includes(manifest.installerType)) {
    atomicWrite(path.join(base, "partitioning"), `${partitioning}\n`);
    atomicWrite(path.join(base, "packagelist"), `${packages.join("\n")}\n`);
    const serviceDirective = services.length ? `services --enabled=${services.join(",")}` : "";
    atomicWrite(path.join(base, "kickstart.custom"), upsertManagedBlock(read(path.join(base, "kickstart.custom")), "TEMPLATE-INSTALLER", [serviceDirective,customConfig].filter(Boolean).join("\n")));
    const timezoneScript = path.join(base, "scripts", "pre.d", "confluent-ui-0050-timezone.sh");
    mkdirSync(path.dirname(timezoneScript), { recursive: true, mode: 0o755 });
    atomicWrite(timezoneScript, `#!/bin/bash\nset -euo pipefail\nprintf '%s\\n' 'timezone ${timezone} --utc' > /tmp/timezone\n`);
    chmodSync(timezoneScript, 0o755);
  } else {
    const autoinstallDirectory = path.join(base, "autoinstall");
    mkdirSync(autoinstallDirectory, { recursive: true, mode: 0o755 });
    const yamlPackages = packages.map((item) => `    - ${JSON.stringify(item)}`).join("\n");
    const storage = partitioning.split(/\r?\n/).map((line) => `    ${line}`).join("\n");
    const lateCommands = ["/custom-installation/post.sh", ...services.map((service) => `curtin in-target --target=/target -- systemctl enable ${service}`)];
    const yamlLateCommands = lateCommands.map((item) => `    - ${JSON.stringify(item)}`).join("\n");
    const custom = customConfig ? `${customConfig.split(/\r?\n/).map((line) => `  ${line}`).join("\n")}\n` : "";
    atomicWrite(path.join(autoinstallDirectory, "user-data"), `#cloud-config\nautoinstall:\n  version: 1\n  timezone: ${JSON.stringify(timezone)}\n  early-commands:\n    - /custom-installation/pre.sh\n  late-commands:\n${yamlLateCommands}\n  packages:\n${yamlPackages}\n  ssh:\n    install-server: true\n  storage:\n${storage}\n${custom}  user-data:\n    runcmd:\n      - /etc/confluent/firstboot.sh\n`);
  }

  const profileYamlPath = path.join(base, "profile.yaml");
  if (existsSync(profileYamlPath)) atomicWrite(profileYamlPath, read(profileYamlPath).replaceAll(sourceProfile,profile));

  for (const [stage, directoryName] of Object.entries(stageDirectories)) {
    const directory = path.join(base, "scripts", directoryName);
    mkdirSync(directory, { recursive: true, mode: 0o755 });
    const stageBackup = path.join(backup, directoryName);
    mkdirSync(stageBackup, { recursive: true, mode: 0o700 });
    for (const filename of readdirSync(directory)) {
      if (!filename.startsWith("confluent-ui-")) continue;
      copyFileSync(path.join(directory, filename), path.join(stageBackup, filename));
    }
    if (!stageDirectories[stage]) fail("脚本阶段不正确。");
  }

  for (const item of manifest.scripts) {
    if (!stageDirectories[item.stage]) fail("脚本阶段不正确。");
    if (!/^[a-z0-9][a-z0-9-]{1,62}$/.test(String(item.slug || ""))) fail("脚本标识格式不正确。");
    if (!["bash", "python"].includes(item.language)) fail("脚本语言不受支持。");
    const nodes = requireTargetNodes(item.nodes, item.slug);
    let content = String(item.content || "");
    if (!content.trim()) fail("脚本内容不能为空。");
    if (/-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:password|passwd|secret|token)\s*=\s*['\"][^'\"]+['\"]/i.test(content)) fail(`脚本 ${item.slug} 疑似包含敏感信息，禁止写入 public Profile。`);
    const checksum = createHash("sha256").update(content).digest("hex");
    if (item.checksum && item.checksum !== checksum) fail(`脚本 ${item.slug} 校验和不匹配。`);
    if (!content.startsWith("#!")) content = `${item.language === "python" ? "#!/usr/bin/env python3" : "#!/bin/bash"}\n${content}`;
    content = guardedScriptContent(item, content, nodes);
    const extension = nodes.length || item.language === "bash" ? "sh" : "py";
    const order = String(Math.max(0, Math.min(Number(item.sortOrder) || 100, 9999))).padStart(4, "0");
    const filename = `confluent-ui-${order}-${item.slug}.${extension}`;
    const target = path.join(base, "scripts", stageDirectories[item.stage], filename);
    atomicWrite(target, content.endsWith("\n") ? content : `${content}\n`);
    chmodSync(target, 0o755);
    desired.add(target);
  }

  for (const directoryName of Object.values(stageDirectories)) {
    const directory = path.join(base, "scripts", directoryName);
    for (const filename of readdirSync(directory)) {
      const target = path.join(directory, filename);
      if (filename.startsWith("confluent-ui-") && !desired.has(target)) unlinkSync(target);
    }
  }
  const publicManifest = { templateId: manifest.templateId, templateVersion: manifest.templateVersion, generatedAt: manifest.generatedAt, sourceProfile, profile, installerType: manifest.installerType, timezone, packages, services, syncFiles, scripts: manifest.scripts.map(({ content, ...item }) => item) };
  atomicWrite(path.join(base, "scripts", ".confluent-ui-manifest.json"), `${JSON.stringify(publicManifest, null, 2)}\n`);
  try {
    if (hadTarget) rmSync(targetBase, { recursive: true, force: true });
    if (hadPrivateTarget) rmSync(targetPrivate, { recursive: true, force: true });
    renameSync(temporaryBase, targetBase);
    if (existsSync(temporaryPrivate)) renameSync(temporaryPrivate, targetPrivate);
    const updated = command(osdeploy, ["updateboot", profile], { timeout: 120_000 });
    if (!updated.ok) throw new Error(updated.output || "osdeploy updateboot 执行失败");
  } catch (error) {
    rmSync(targetBase, { recursive: true, force: true });
    rmSync(targetPrivate, { recursive: true, force: true });
    if (hadTarget && existsSync(path.join(backup, "public"))) cpSync(path.join(backup, "public"), targetBase, { recursive: true, preserveTimestamps: true });
    if (hadPrivateTarget && existsSync(path.join(backup, "private"))) cpSync(path.join(backup, "private"), targetPrivate, { recursive: true, preserveTimestamps: true });
    rmSync(temporaryBase, { recursive: true, force: true });
    rmSync(temporaryPrivate, { recursive: true, force: true });
    fail(`部署 Profile 生成失败，已恢复原状态：${String(error.message || error)}`);
  }
  unlinkSync(manifestPath);
  process.stdout.write(JSON.stringify({ success: true, profile, sourceProfile, backup: hadTarget || hadPrivateTarget ? backup : "", scriptCount: manifest.scripts.length }));
}

requireRoot();
const [action, target, operation] = process.argv.slice(2);
if (action === "refresh-hosts") {
  execFileSync(confluent2hosts, ["everything", "-a", "-f"], { stdio: "pipe" });
  process.stdout.write(JSON.stringify({ success: true, action }));
} else if (action === "baseline") {
  applyBaseline(target);
} else if (action === "materialize") {
  materializeScripts(target);
} else if (action === "service-check") {
  process.stdout.write(JSON.stringify(serviceCheck(target)));
} else if (action === "service-control") {
  process.stdout.write(JSON.stringify(controlService(target, operation)));
} else if (action === "service-remediate") {
  process.stdout.write(JSON.stringify(remediateService(target, operation)));
} else if (action === "service-config") {
  applyServiceConfig(target);
} else if (action === "iso-browser-list") {
  process.stdout.write(JSON.stringify(isoBrowserList(target)));
} else if (action === "iso-import-check") {
  process.stdout.write(JSON.stringify(isoImportCheck(target)));
} else if (action === "iso-import-start") {
  process.stdout.write(JSON.stringify(isoImportStart(target)));
} else if (action === "iso-import-status") {
  process.stdout.write(JSON.stringify(isoImportStatus(target)));
} else {
  fail("不支持的管理动作。");
}

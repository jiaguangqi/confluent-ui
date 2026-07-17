import path from "node:path";
import { spawn } from "node:child_process";
import { runCommand } from "./system-probe.js";

const targetPattern = /^[a-zA-Z0-9][a-zA-Z0-9_,.\[\]-]{0,511}$/;
const nodeNamePattern = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/;
const commands = new Set(["nodelist", "nodegrouplist", "nodegroupattrib", "osdeploy", "nodepower", "nodedeploy", "nodeattrib", "nodedefine", "noderemove", "nodeboot", "nodeshell", "nodeapply"]);

export function parseLineList(output: string) {
  return [...new Set(output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

export function parseDeploymentProfiles(output: string) {
  const result = { distributions: [] as string[], profiles: [] as string[] };
  let section: "distributions" | "profiles" | null = null;
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (/^Distributions:/i.test(line)) { section = "distributions"; continue; }
    if (/^Profiles:/i.test(line)) { section = "profiles"; continue; }
    if (!line || !section) continue;
    result[section].push(line);
  }
  result.distributions = [...new Set(result.distributions)].sort();
  result.profiles = [...new Set(result.profiles)].sort();
  return result;
}

export function parseNodePower(output: string) {
  return output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const index = line.indexOf(":");
    const node = index === -1 ? line : line.slice(0, index).trim();
    const detail = index === -1 ? "" : line.slice(index + 1).trim();
    const state: "on" | "off" | "unknown" = /^on\b/i.test(detail) ? "on" : /^off\b/i.test(detail) ? "off" : "unknown";
    return { node, state, detail };
  });
}

type ConfluentRunner = (
  executable: string,
  args: string[],
  timeoutMs?: number,
  environment?: Record<string, string>
) => Promise<{ stdout: string; stderr: string; exitCode: number; durationMs: number }>;

type SecretWriter = (
  executable: string,
  args: string[],
  value: string,
  timeoutMs: number,
  environment: Record<string, string>
) => Promise<{ exitCode: number }>;

function writeProtectedAttribute(
  executable: string,
  args: string[],
  value: string,
  timeoutMs: number,
  environment: Record<string, string>
) {
  return new Promise<{ exitCode: number }>((resolve, reject) => {
    const child = spawn(executable, args, {
      stdio: ["pipe", "ignore", "ignore"],
      env: { PATH: process.env.PATH || "/usr/bin:/bin", LANG: "C.UTF-8", LC_ALL: "C.UTF-8", ...environment }
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.once("error", (error) => { clearTimeout(timer); reject(error); });
    child.once("close", (code) => { clearTimeout(timer); resolve({ exitCode: code ?? 1 }); });
    child.stdin.end(`${value}\n${value}\n`);
  });
}

export class ConfluentAdapter {
  private readonly user: string;
  private readonly passphrase: string;
  private readonly runner: ConfluentRunner;
  private readonly secretWriter: SecretWriter;

  constructor(
    private readonly binDir: string,
    options: { user?: string; passphrase?: string; runner?: ConfluentRunner; secretWriter?: SecretWriter } = {}
  ) {
    this.user = options.user || "";
    this.passphrase = options.passphrase || "";
    this.runner = options.runner || runCommand;
    this.secretWriter = options.secretWriter || writeProtectedAttribute;
  }

  private async execute(command: string, args: string[], timeoutMs = 15_000) {
    if (!commands.has(command)) throw new Error("不允许的 Confluent 命令。");
    const environment: Record<string, string> = this.user && this.passphrase
      ? { CONFLUENT_USER: this.user, CONFLUENT_PASSPHRASE: this.passphrase }
      : {};
    const result = await this.runner(path.join(this.binDir, command), args, timeoutMs, environment);
    if (result.exitCode !== 0) throw new Error(`${command} 执行失败。`);
    return result.stdout;
  }

  async listNodes(target = "everything") {
    if (!targetPattern.test(target)) throw new Error("节点范围格式不正确。");
    return parseLineList(await this.execute("nodelist", [target]));
  }

  async listGroups() {
    return parseLineList(await this.execute("nodegrouplist", []));
  }

  async listDeploymentProfiles() {
    return parseDeploymentProfiles(await this.execute("osdeploy", ["list"]));
  }

  async listPower(target = "everything") {
    if (!targetPattern.test(target)) throw new Error("节点范围格式不正确。");
    return parseNodePower(await this.execute("nodepower", [target, "status"], 30_000));
  }

  async getDeploymentStatus(target = "everything") {
    if (!targetPattern.test(target)) throw new Error("节点范围格式不正确。");
    return this.execute("nodedeploy", [target], 30_000);
  }

  async executeOperation(command: "nodepower" | "nodeboot" | "nodeshell" | "nodeapply" | "nodedeploy", args: string[], timeoutMs = 120_000) {
    if (!args.length || args.some((value) => value.length > 4096 || /[\0\r\n]/.test(value))) throw new Error("批量操作参数不安全。");
    return this.execute(command,args,Math.min(Math.max(timeoutMs,5_000),600_000));
  }

  async definePlannedNode(input: { name: string; groups: string[]; ipAddress: string; pxeMac: string; bmcAddress: string; profileName: string; bootMode: "uefi" | "legacy" }) {
    if (!nodeNamePattern.test(input.name)) throw new Error("节点名称格式不正确。");
    if (!input.groups.length || input.groups.some((group) => !/^[a-z0-9]+$/.test(group))) throw new Error("节点组格式不正确。");
    await this.execute("nodedefine",[input.name,`groups=${input.groups.join(",")}`]);
    const attributes = [
      input.pxeMac ? `net.hwaddr=${input.pxeMac}` : "",
      input.ipAddress ? `net.ipv4_address=${input.ipAddress}` : "",
      input.bmcAddress ? `hardwaremanagement.manager=${input.bmcAddress}` : "",
      input.profileName ? `deployment.pendingprofile=${input.profileName}` : "",
      `custom.bootmode=${input.bootMode}`
    ].filter(Boolean);
    if (attributes.length) await this.execute("nodeattrib",[input.name,...attributes]);
    return { configured:true };
  }

  async updatePlannedNode(input: { name: string; groups: string[]; ipAddress: string; pxeMac: string; bmcAddress: string; profileName: string; bootMode: "uefi" | "legacy" }) {
    if (!nodeNamePattern.test(input.name)) throw new Error("节点名称格式不正确。");
    if (!input.groups.length || input.groups.some((group) => !/^[a-z0-9]+$/.test(group))) throw new Error("节点组格式不正确。");
    await this.execute("nodeattrib",[
      input.name,
      `groups=${input.groups.join(",")}`,
      `net.hwaddr=${input.pxeMac}`,
      `net.ipv4_address=${input.ipAddress}`,
      `hardwaremanagement.manager=${input.bmcAddress}`,
      `deployment.pendingprofile=${input.profileName}`,
      `custom.bootmode=${input.bootMode}`
    ]);
    return { configured:true };
  }

  async removePlannedNode(name: string) {
    if (!nodeNamePattern.test(name)) throw new Error("节点名称格式不正确。");
    await this.execute("noderemove",[name]);
    return { removed:true };
  }

  async configureBmcCredentials(input: {
    node: string;
    address: string;
    method: "ipmi" | "redfish";
    privilege: "user" | "operator" | "administrator";
    username: string;
    password: string;
  }) {
    if (!nodeNamePattern.test(input.node)) throw new Error("节点名称格式不正确。");
    const environment: Record<string, string> = this.user && this.passphrase
      ? { CONFLUENT_USER: this.user, CONFLUENT_PASSPHRASE: this.passphrase }
      : {};
    await this.execute("nodeattrib", [
      input.node,
      `hardwaremanagement.manager=${input.address}`,
      `hardwaremanagement.method=${input.method}`,
      `custom.hardwaremanagementprivilege=${input.privilege}`
    ]);
    for (const [attribute, value] of [["bmcuser", input.username], ["bmcpass", input.password]] as const) {
      const result = await this.secretWriter(path.join(this.binDir, "nodeattrib"), [input.node, "-p", attribute], value, 15_000, environment);
      if (result.exitCode !== 0) throw new Error(`节点 ${input.node} 的 IPMI 受保护凭据写入失败。`);
    }
    return { configured: true };
  }

  async configureRootPassword(input: { node: string; password: string }) {
    if (!nodeNamePattern.test(input.node)) throw new Error("节点名称格式不正确。");
    const environment: Record<string, string> = this.user && this.passphrase
      ? { CONFLUENT_USER: this.user, CONFLUENT_PASSPHRASE: this.passphrase }
      : {};
    const result = await this.secretWriter(path.join(this.binDir, "nodeattrib"), [input.node, "-p", "crypted.rootpassword"], input.password, 15_000, environment);
    if (result.exitCode !== 0) throw new Error(`节点 ${input.node} 的 root 受保护密码写入失败。`);
    return { configured: true };
  }

  async getGlobalRootPasswordStatus(group = "everything") {
    if (!nodeNamePattern.test(group)) throw new Error("全局节点组名称格式不正确。");
    const output = await this.execute("nodegroupattrib", [group, "crypted.rootpassword"]);
    const prefix = `${group}: crypted.rootpassword:`;
    const value = output.split(/\r?\n/).find((line) => line.startsWith(prefix))?.slice(prefix.length).trim() || "";
    return { group, configured: Boolean(value) };
  }

  async configureGlobalRootPassword(input: { group?: string; password: string }) {
    const group = input.group || "everything";
    if (!nodeNamePattern.test(group)) throw new Error("全局节点组名称格式不正确。");
    const environment: Record<string, string> = this.user && this.passphrase
      ? { CONFLUENT_USER: this.user, CONFLUENT_PASSPHRASE: this.passphrase }
      : {};
    const result = await this.secretWriter(path.join(this.binDir, "nodegroupattrib"), [group, "-p", "crypted.rootpassword"], input.password, 15_000, environment);
    if (result.exitCode !== 0) throw new Error("PXE 安装 root 密码写入 Confluent 全局节点组失败。");
    return { group, configured: true };
  }
}

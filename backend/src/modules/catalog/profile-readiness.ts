import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";

type Finding = { code: string; message: string; detail: string };
type Fetcher = (input: string | URL, init?: RequestInit) => Promise<Response>;

export type ProfileDiagnostic = {
  profile: string;
  directory: string;
  ready: boolean;
  format: "confluent-native" | "legacy-custom" | "unknown";
  installConfigSource: "confluent-default" | "profile-custom" | "missing";
  installerType: "kickstart" | "autoinstall" | "autoyast" | "preseed" | "unknown";
  installConfigPath: string;
  checks: { profileYaml: boolean; bootIpxe: boolean; installConfig: boolean; nativeProfile: boolean };
  repositoryChecks: Array<{ url: string; ok: boolean; status: number }>;
  errors: Finding[];
  warnings: Finding[];
};

function finding(code: string, message: string, detail = ""): Finding { return { code, message, detail }; }

async function readText(file: string) {
  try { return await readFile(file, "utf8"); } catch { return ""; }
}

async function isFile(file: string) {
  try { return (await stat(file)).isFile(); } catch { return false; }
}

async function findInstallConfig(base: string) {
  for (const relative of ["kickstart","autoinstall/user-data","autoyast/autoinst.xml","autoinst.xml","preseed.cfg"]) {
    const candidate = path.join(base,relative);
    if (await isFile(candidate)) return candidate;
  }
  for (const directory of [base, path.join(base, "cfg")]) {
    try {
      const entries = await readdir(directory, { withFileTypes: true });
      const candidate = entries.find((entry) => entry.isFile() && /(^kickstart(?:\.custom)?$|\.ks$|autoinstall|autoyast)/i.test(entry.name));
      if (candidate) return path.join(directory, candidate.name);
    } catch { /* 不存在的目录不参与识别 */ }
  }
  return "";
}

function installerTypeFromPath(value: string): ProfileDiagnostic["installerType"] {
  const normalized = value.toLowerCase();
  if (normalized.includes("autoinstall")) return "autoinstall";
  if (normalized.includes("autoyast") || normalized.includes("autoinst.xml")) return "autoyast";
  if (normalized.includes("preseed")) return "preseed";
  if (/kickstart|\.ks$/.test(normalized)) return "kickstart";
  return "unknown";
}

export function profileUrls(bootIpxe: string, installConfig: string) {
  const variables: Record<string,string> = {};
  for (const match of bootIpxe.matchAll(/^set\s+([A-Za-z0-9_-]+)\s+(\S+)\s*$/gm)) variables[match[1]] = match[2];
  let bootBody = bootIpxe.replace(/^set\s+[A-Za-z0-9_-]+\s+\S+\s*$/gm, "");
  for (const [name,value] of Object.entries(variables)) bootBody = bootBody.replaceAll(`\${${name}}`,value);
  const urls: string[] = [];
  for (const match of `${bootBody}\n${installConfig}`.matchAll(/https?:\/\/[^\s"'<>]+/gi)) {
    const url = match[0].replace(/[),;]+$/, "");
    if (!/\$[A-Za-z_{]/.test(url) && !urls.includes(url)) urls.push(url);
  }
  return urls.slice(0,8);
}

export function createProfileReadinessService(input: { profileRoot: string; fetcher?: Fetcher; cacheMs?: number }) {
  const fetcher = input.fetcher || fetch;
  const cacheMs = input.cacheMs ?? 60_000;
  let cache: { key: string; expiresAt: number; value: ProfileDiagnostic[] } | null = null;

  async function checkUrl(url: string) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(),4_000);
    try {
      const response = await fetcher(url,{ method:"HEAD",redirect:"follow",signal:controller.signal });
      return { url,ok:response.ok,status:response.status };
    } catch {
      return { url,ok:false,status:0 };
    } finally { clearTimeout(timer); }
  }

  async function inspectOne(profile: string): Promise<ProfileDiagnostic> {
    const errors: Finding[] = [];
    const warnings: Finding[] = [];
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,126}$/.test(profile)) {
      return { profile,directory:"",ready:false,format:"unknown",installConfigSource:"missing",installerType:"unknown",installConfigPath:"",checks:{ profileYaml:false,bootIpxe:false,installConfig:false,nativeProfile:false },repositoryChecks:[],errors:[finding("INVALID_PROFILE_NAME","Profile 名称格式不安全。")],warnings:[] };
    }
    const base = path.join(input.profileRoot,profile);
    const profileYamlPath = path.join(base,"profile.yaml");
    const bootIpxePath = path.join(base,"boot.ipxe");
    const installConfigPath = await findInstallConfig(base);
    const [profileYaml,bootIpxe,installConfig,nativeFiles] = await Promise.all([
      readText(profileYamlPath),readText(bootIpxePath),installConfigPath ? readText(installConfigPath) : "",
      Promise.all(["manifest.yaml","kickstart","partitioning","packagelist"].map((name) => isFile(path.join(base,name))))
    ]);
    // manifest.yaml 由 Confluent 以 0600 创建；服务只需确认标准文件集合存在，不应要求读取受限内容。
    const installerType = installerTypeFromPath(installConfigPath);
    const nativeProfile = nativeFiles.every(Boolean) || (installerType === "autoinstall" && Boolean(profileYaml) && Boolean(bootIpxe));
    const format = nativeProfile ? "confluent-native" : installConfigPath ? "legacy-custom" : "unknown";
    const installConfigSource = nativeProfile ? "confluent-default" : installConfigPath ? "profile-custom" : "missing";
    const checks = { profileYaml:Boolean(profileYaml),bootIpxe:Boolean(bootIpxe),installConfig:Boolean(installConfigPath),nativeProfile };
    if (!checks.profileYaml) errors.push(finding("MISSING_PROFILE_YAML","缺少 profile.yaml。",profileYamlPath));
    if (!checks.bootIpxe) errors.push(finding("MISSING_BOOT_IPXE","缺少 boot.ipxe。",bootIpxePath));
    if (!checks.installConfig) errors.push(finding("INSTALL_CONFIG_NOT_FOUND","未识别到 Kickstart、Autoinstall 或 AutoYaST 配置。",base));
    if (bootIpxe && !/^#!ipxe/m.test(bootIpxe)) errors.push(finding("INVALID_BOOT_IPXE","boot.ipxe 不是有效的 iPXE 脚本。",bootIpxePath));
    if (bootIpxe && (!/\b(kernel|linux|imgfetch)\b/i.test(bootIpxe) || !/\binitrd\b/i.test(bootIpxe))) errors.push(finding("MISSING_BOOT_ASSETS","boot.ipxe 没有同时引用内核和 initramfs。",bootIpxePath));

    const combined = `${bootIpxe}\n${installConfig}`;
    const hardcodedAddress = /(?:ip=|--ip=)(?:\d{1,3}\.){3}\d{1,3}/i.test(combined);
    const hardcodedHostname = /--hostname=(?!\{)[a-z0-9_.-]+/i.test(installConfig);
    if (hardcodedAddress || hardcodedHostname) errors.push(finding("HARDCODED_NODE_NETWORK","Profile 写死了节点 IP 或主机名，不能安全用于新节点。",[hardcodedAddress ? "检测到固定 IPv4 地址" : "",hardcodedHostname ? "检测到固定主机名" : ""].filter(Boolean).join("，")));

    const repositoryChecks = await Promise.all(profileUrls(bootIpxe,installConfig).map(checkUrl));
    for (const check of repositoryChecks.filter((item) => !item.ok)) errors.push(finding("REPOSITORY_UNAVAILABLE","安装源或启动资源不可访问。",`${check.url} 返回 ${check.status || "连接失败"}`));
    if (format === "legacy-custom") warnings.push(finding("LEGACY_CUSTOM_PROFILE","这是自定义旧式 Profile，需逐项检查固定网络、安装源和节点适用范围。",base));
    return { profile,directory:base,ready:errors.length === 0,format,installConfigSource,installerType,installConfigPath,checks,repositoryChecks,errors,warnings };
  }

  return {
    async inspect(profiles: string[], force = false) {
      const normalized = [...new Set(profiles)].sort();
      const key = normalized.join("\n");
      if (!force && cache?.key === key && cache.expiresAt > Date.now()) return cache.value;
      const value = await Promise.all(normalized.map(inspectOne));
      cache = { key,expiresAt:Date.now() + cacheMs,value };
      return value;
    }
  };
}

export type ProfileReadinessService = ReturnType<typeof createProfileReadinessService>;

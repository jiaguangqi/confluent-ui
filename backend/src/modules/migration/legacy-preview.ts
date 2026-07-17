import { execFile } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import type { Queryable } from "../../db/pool.js";

const execFileAsync = promisify(execFile);

type LegacyRow = Record<string, unknown>;

export type LegacySnapshot = {
  workflows: LegacyRow[];
  nodePlans: LegacyRow[];
  nodeGroups: LegacyRow[];
  osImages: LegacyRow[];
  installTemplates: LegacyRow[];
  scripts: LegacyRow[];
  scriptVersions: LegacyRow[];
  scriptAssignments: LegacyRow[];
  jobs: LegacyRow[];
};

export type PlatformState = {
  nodes: Array<{ id: string; name: string }>;
  groups: Array<{ id: string; name: string }>;
  interfaces: Array<{ nodeId: string; mac: string; ip: string }>;
  bmcEndpoints: Array<{ nodeId: string; address: string }>;
  imageProfiles: string[];
  templateNames: string[];
  scriptSlugs: string[];
  deploymentCount: number;
  jobCount: number;
};

export type MigrationIssue = {
  severity: "blocking" | "warning";
  code: string;
  resource: string;
  legacyId: string;
  field: string;
  value: string;
  message: string;
};

export type MigrationResourceSummary = {
  key: string;
  label: string;
  legacyCount: number;
  platformCount: number;
  newCount: number;
  mergeCount: number;
  conflictCount: number;
  status: "ready" | "attention" | "blocked";
};

export type LegacyMigrationPreview = {
  source: { databaseName: string; sizeBytes: number; updatedAt: string };
  scannedAt: string;
  ready: boolean;
  totals: { legacyRecords: number; newRecords: number; mergeRecords: number; blockingIssues: number; warnings: number };
  resources: MigrationResourceSummary[];
  issues: MigrationIssue[];
  notes: string[];
};

const legacyTables = {
  workflows: "workflows",
  nodePlans: "node_plans",
  nodeGroups: "node_groups",
  osImages: "os_images",
  installTemplates: "install_templates",
  scripts: "scripts",
  scriptVersions: "script_versions",
  scriptAssignments: "script_assignments",
  jobs: "jobs"
} as const;

function text(value: unknown) {
  return String(value ?? "").trim();
}

function normalizeMac(value: unknown) {
  const raw = text(value).toLowerCase().replace(/-/g, ":");
  const compact = raw.replace(/:/g, "");
  return /^[0-9a-f]{12}$/.test(compact) ? compact.match(/.{2}/g)?.join(":") || raw : raw;
}

function parseJsonArray(value: unknown) {
  try {
    const parsed = JSON.parse(text(value) || "[]");
    return Array.isArray(parsed) ? parsed.map(text).filter(Boolean) : [];
  } catch {
    return [];
  }
}

export function parseSqliteCsv(input: string): LegacyRow[] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < input.length; index += 1) {
    const char = input[index];
    if (quoted) {
      if (char === '"' && input[index + 1] === '"') { field += '"'; index += 1; }
      else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") { record.push(field); field = ""; }
    else if (char === "\n") { record.push(field.replace(/\r$/, "")); records.push(record); record = []; field = ""; }
    else field += char;
  }
  if (field || record.length) { record.push(field.replace(/\r$/, "")); records.push(record); }
  const [headers, ...rows] = records.filter((item) => item.some((value) => value !== ""));
  if (!headers) return [];
  return rows.map((values) => Object.fromEntries(headers.map((header, index) => [header, values[index] ?? ""])));
}

async function sqliteRows(databasePath: string, sql: string): Promise<LegacyRow[]> {
  const result = await execFileAsync("sqlite3", ["-readonly", "-header", "-csv", databasePath, sql], {
    timeout: 15_000,
    maxBuffer: 8 * 1024 * 1024
  });
  return parseSqliteCsv(result.stdout);
}

export async function readLegacySnapshot(databasePath: string): Promise<{ snapshot: LegacySnapshot; source: LegacyMigrationPreview["source"] }> {
  if (!path.isAbsolute(databasePath)) throw new Error("旧版数据库路径必须是绝对路径");
  if (!existsSync(databasePath)) throw new Error("未找到旧版平台数据库");
  const metadata = statSync(databasePath);
  if (!metadata.isFile()) throw new Error("旧版数据库路径不是文件");
  const tables = new Set((await sqliteRows(databasePath, "SELECT name FROM sqlite_master WHERE type='table'")).map((row) => text(row.name)));
  const entries = await Promise.all(Object.entries(legacyTables).map(async ([key, table]) => {
    if (!tables.has(table)) return [key, []] as const;
    return [key, await sqliteRows(databasePath, `SELECT * FROM ${table}`)] as const;
  }));
  return {
    snapshot: Object.fromEntries(entries) as LegacySnapshot,
    source: { databaseName: path.basename(databasePath), sizeBytes: metadata.size, updatedAt: metadata.mtime.toISOString() }
  };
}

async function readPlatformState(pool: Queryable): Promise<PlatformState> {
  const [nodes, groups, interfaces, bmc, images, templates, scripts, deployments, jobs] = await Promise.all([
    pool.query("SELECT id::text,name FROM nodes"),
    pool.query("SELECT id::text,name FROM node_groups"),
    pool.query("SELECT node_id::text,COALESCE(mac_address::text,'') AS mac,COALESCE(ipv4_address::text,'') AS ip FROM node_interfaces WHERE is_pxe=true"),
    pool.query("SELECT node_id::text,COALESCE(address::text,'') AS address FROM bmc_endpoints"),
    pool.query("SELECT profile_name FROM os_images"),
    pool.query("SELECT name FROM install_templates"),
    pool.query("SELECT slug FROM scripts"),
    pool.query("SELECT count(*) AS count FROM deployments"),
    pool.query("SELECT count(*) AS count FROM jobs")
  ]);
  return {
    nodes: nodes.rows.map((row) => ({ id: text(row.id), name: text(row.name) })),
    groups: groups.rows.map((row) => ({ id: text(row.id), name: text(row.name) })),
    interfaces: interfaces.rows.map((row) => ({ nodeId: text(row.node_id), mac: normalizeMac(row.mac), ip: text(row.ip) })),
    bmcEndpoints: bmc.rows.map((row) => ({ nodeId: text(row.node_id), address: text(row.address) })),
    imageProfiles: images.rows.map((row) => text(row.profile_name)),
    templateNames: templates.rows.map((row) => text(row.name)),
    scriptSlugs: scripts.rows.map((row) => text(row.slug)),
    deploymentCount: Number(deployments.rows[0]?.count || 0),
    jobCount: Number(jobs.rows[0]?.count || 0)
  };
}

function duplicateIssues(rows: LegacyRow[], field: string, resource: string, normalize = text): MigrationIssue[] {
  const seen = new Map<string, LegacyRow>();
  const issues: MigrationIssue[] = [];
  for (const row of rows) {
    const value = normalize(row[field]);
    if (!value) continue;
    const first = seen.get(value);
    if (first) {
      issues.push({ severity: "blocking", code: `LEGACY_DUPLICATE_${field.toUpperCase()}`, resource, legacyId: text(row.id), field, value, message: `${resource}中存在重复的${field}，必须先消除重复记录。` });
    } else seen.set(value, row);
  }
  return issues;
}

function matchedCounts(rows: LegacyRow[], field: string, existing: Set<string>) {
  const mergeCount = rows.filter((row) => existing.has(text(row[field]))).length;
  return { mergeCount, newCount: rows.length - mergeCount };
}

export function buildLegacyMigrationPreview(snapshot: LegacySnapshot, platform: PlatformState, source: LegacyMigrationPreview["source"], scannedAt = new Date().toISOString()): LegacyMigrationPreview {
  const issues: MigrationIssue[] = [
    ...duplicateIssues(snapshot.nodePlans, "hostname", "节点规划"),
    ...duplicateIssues(snapshot.nodePlans, "ip_address", "节点规划"),
    ...duplicateIssues(snapshot.nodePlans, "pxe_mac", "节点规划", normalizeMac),
    ...duplicateIssues(snapshot.nodePlans, "bmc_address", "节点规划"),
    ...duplicateIssues(snapshot.nodeGroups, "name", "节点组"),
    ...duplicateIssues(snapshot.osImages, "profile_name", "系统镜像"),
    ...duplicateIssues(snapshot.installTemplates, "name", "安装模板"),
    ...duplicateIssues(snapshot.scripts, "slug", "脚本")
  ];
  const nodeByName = new Map(platform.nodes.map((node) => [node.name, node.id]));
  const groupNames = new Set(platform.groups.map((group) => group.name));
  const platformNodeNames = new Set(platform.nodes.map((node) => node.name));
  const platformMacOwner = new Map(platform.interfaces.filter((item) => item.mac).map((item) => [item.mac, item.nodeId]));
  const platformIpOwner = new Map(platform.interfaces.filter((item) => item.ip).map((item) => [item.ip, item.nodeId]));
  const platformBmcOwner = new Map(platform.bmcEndpoints.filter((item) => item.address).map((item) => [item.address, item.nodeId]));
  const legacyGroupNames = new Set(snapshot.nodeGroups.map((row) => text(row.name)));

  for (const row of snapshot.nodePlans) {
    const hostname = text(row.hostname);
    const nodeId = nodeByName.get(hostname) || "";
    const values = [
      { field: "pxe_mac", label: "PXE MAC", value: normalizeMac(row.pxe_mac), owners: platformMacOwner },
      { field: "ip_address", label: "业务 IP", value: text(row.ip_address), owners: platformIpOwner },
      { field: "bmc_address", label: "BMC IP", value: text(row.bmc_address), owners: platformBmcOwner }
    ];
    for (const item of values) {
      const owner = item.value ? item.owners.get(item.value) : "";
      if (owner && owner !== nodeId) issues.push({ severity: "blocking", code: "PLATFORM_UNIQUE_CONFLICT", resource: "节点规划", legacyId: text(row.id), field: item.field, value: item.value, message: `${hostname} 的${item.label}已被其他平台节点占用。` });
    }
    const groups = parseJsonArray(row.node_groups_json).length ? parseJsonArray(row.node_groups_json) : text(row.node_group).split(",").map(text).filter(Boolean);
    for (const group of groups) {
      if (!legacyGroupNames.has(group) && !groupNames.has(group)) issues.push({ severity: "warning", code: "GROUP_WILL_BE_MISSING", resource: "节点规划", legacyId: text(row.id), field: "node_groups", value: group, message: `${hostname} 引用了未登记的节点组 ${group}。` });
    }
  }
  for (const group of snapshot.nodeGroups) {
    const name = text(group.name);
    if (!/^[a-z0-9]+$/.test(name)) issues.push({ severity: "blocking", code: "INVALID_GROUP_NAME", resource: "节点组", legacyId: text(group.id), field: "name", value: name, message: `节点组 ${name} 不符合小写字母和数字命名规则。` });
    if (platformNodeNames.has(name) || snapshot.nodePlans.some((node) => text(node.hostname) === name)) issues.push({ severity: "blocking", code: "GROUP_NODE_NAME_CONFLICT", resource: "节点组", legacyId: text(group.id), field: "name", value: name, message: `节点组 ${name} 与节点主机名冲突。` });
  }
  const imageIds = new Set(snapshot.osImages.map((row) => text(row.id)));
  for (const template of snapshot.installTemplates) {
    const imageId = text(template.image_id);
    if (imageId && !imageIds.has(imageId)) issues.push({ severity: "warning", code: "TEMPLATE_IMAGE_MISSING", resource: "安装模板", legacyId: text(template.id), field: "image_id", value: imageId, message: `安装模板 ${text(template.name)} 引用的系统镜像不存在。` });
  }
  const scriptIds = new Set(snapshot.scripts.map((row) => text(row.id)));
  for (const version of snapshot.scriptVersions) {
    if (!scriptIds.has(text(version.script_id))) issues.push({ severity: "blocking", code: "SCRIPT_VERSION_ORPHAN", resource: "脚本版本", legacyId: text(version.id), field: "script_id", value: text(version.script_id), message: "脚本版本找不到对应脚本。" });
  }

  const resourceDefinitions = [
    { key: "nodes", label: "节点规划", rows: snapshot.nodePlans, field: "hostname", existing: new Set(platform.nodes.map((item) => item.name)), platformCount: platform.nodes.length },
    { key: "groups", label: "节点组", rows: snapshot.nodeGroups, field: "name", existing: new Set(platform.groups.map((item) => item.name)), platformCount: platform.groups.length },
    { key: "images", label: "系统镜像", rows: snapshot.osImages, field: "profile_name", existing: new Set(platform.imageProfiles), platformCount: platform.imageProfiles.length },
    { key: "templates", label: "安装模板", rows: snapshot.installTemplates, field: "name", existing: new Set(platform.templateNames), platformCount: platform.templateNames.length },
    { key: "scripts", label: "脚本仓库", rows: snapshot.scripts, field: "slug", existing: new Set(platform.scriptSlugs), platformCount: platform.scriptSlugs.length },
    { key: "deployments", label: "部署流程", rows: snapshot.workflows, field: "id", existing: new Set<string>(), platformCount: platform.deploymentCount },
    { key: "jobs", label: "任务记录", rows: snapshot.jobs, field: "id", existing: new Set<string>(), platformCount: platform.jobCount }
  ];
  const resources = resourceDefinitions.map((definition) => {
    const counts = matchedCounts(definition.rows, definition.field, definition.existing);
    const conflictCount = issues.filter((issue) => issue.severity === "blocking" && issue.resource === definition.label).length;
    const warningCount = issues.filter((issue) => issue.severity === "warning" && issue.resource === definition.label).length;
    return { key: definition.key, label: definition.label, legacyCount: definition.rows.length, platformCount: definition.platformCount, ...counts, conflictCount, status: conflictCount ? "blocked" : warningCount ? "attention" : "ready" } as MigrationResourceSummary;
  });
  const blockingIssues = issues.filter((issue) => issue.severity === "blocking").length;
  const warnings = issues.length - blockingIssues;
  return {
    source,
    scannedAt,
    ready: blockingIssues === 0,
    totals: {
      legacyRecords: resources.reduce((sum, resource) => sum + resource.legacyCount, 0),
      newRecords: resources.reduce((sum, resource) => sum + resource.newCount, 0),
      mergeRecords: resources.reduce((sum, resource) => sum + resource.mergeCount, 0),
      blockingIssues,
      warnings
    },
    resources,
    issues,
    notes: [
      "本次仅只读盘点旧版 SQLite，不会修改旧库或写入 PostgreSQL。",
      "节点凭据只迁移是否已配置和引用标识，不读取、不显示明文密码。",
      "正式迁移必须在阻断冲突清零、完成数据库备份并人工确认后执行。"
    ]
  };
}

export function createLegacyMigrationPreviewService(input: { databasePath: string; pool: Queryable }) {
  return {
    async preview() {
      const [{ snapshot, source }, platform] = await Promise.all([
        readLegacySnapshot(input.databasePath),
        readPlatformState(input.pool)
      ]);
      return buildLegacyMigrationPreview(snapshot, platform, source);
    }
  };
}

import { DatabaseSync } from "./sqlite.js";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { normalizeMac, normalizeNodeGroups, validateNodeGroupName } from "./platform.js";

const defaultNodeGroups = {
  cpu: "CPU 计算节点",
  gpu: "GPU 计算节点",
  fat: "大内存节点",
  mpi: "MPI 计算节点",
  hpc: "高性能计算节点",
  ai: "AI 智算节点",
  all: "集群全部节点"
};

const migrations = [
  `CREATE TABLE IF NOT EXISTS workflows (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'draft',
    current_stage INTEGER NOT NULL DEFAULT 1, template_id TEXT, config_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS node_plans (
    id TEXT PRIMARY KEY, workflow_id TEXT NOT NULL, hostname TEXT NOT NULL UNIQUE, purpose TEXT NOT NULL DEFAULT '',
    node_group TEXT NOT NULL DEFAULT '', ip_address TEXT NOT NULL UNIQUE, pxe_mac TEXT NOT NULL UNIQUE,
    bmc_address TEXT NOT NULL DEFAULT '', bmc_user_ref TEXT NOT NULL DEFAULT '', bmc_password_ref TEXT NOT NULL DEFAULT '',
    root_password_ref TEXT NOT NULL DEFAULT '', bmc_privilege TEXT NOT NULL DEFAULT 'operator', boot_mode TEXT NOT NULL DEFAULT 'uefi',
    hardware_json TEXT NOT NULL DEFAULT '{}', validation_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    FOREIGN KEY(workflow_id) REFERENCES workflows(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS node_plans_workflow_idx ON node_plans(workflow_id)`,
  `CREATE TRIGGER IF NOT EXISTS node_plans_bmc_address_unique_insert
    BEFORE INSERT ON node_plans
    WHEN NEW.bmc_address <> '' AND EXISTS (SELECT 1 FROM node_plans WHERE bmc_address = NEW.bmc_address)
    BEGIN SELECT RAISE(ABORT, 'node_plans.bmc_address duplicate'); END`,
  `CREATE TRIGGER IF NOT EXISTS node_plans_bmc_address_unique_update
    BEFORE UPDATE OF bmc_address ON node_plans
    WHEN NEW.bmc_address <> '' AND EXISTS (SELECT 1 FROM node_plans WHERE bmc_address = NEW.bmc_address AND id <> NEW.id)
    BEGIN SELECT RAISE(ABORT, 'node_plans.bmc_address duplicate'); END`,
  `CREATE TABLE IF NOT EXISTS node_groups (
    id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, purpose TEXT NOT NULL DEFAULT '', member_expression TEXT NOT NULL DEFAULT '',
    builtin INTEGER NOT NULL DEFAULT 0, sync_status TEXT NOT NULL DEFAULT 'pending', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS os_images (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, os_family TEXT NOT NULL, version TEXT NOT NULL, arch TEXT NOT NULL,
    source_path TEXT NOT NULL, profile_name TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'ready', checksum TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS install_templates (
    id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, image_id TEXT, profile_name TEXT NOT NULL, timezone TEXT NOT NULL,
    partitioning TEXT NOT NULL, packages_json TEXT NOT NULL DEFAULT '[]', services_json TEXT NOT NULL DEFAULT '[]',
    kickstart_custom TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'draft', version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    FOREIGN KEY(image_id) REFERENCES os_images(id) ON DELETE SET NULL
  )`,
  `CREATE TABLE IF NOT EXISTS scripts (
    id TEXT PRIMARY KEY, slug TEXT NOT NULL UNIQUE, name TEXT NOT NULL, category TEXT NOT NULL, language TEXT NOT NULL,
    stage TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'draft', current_version_id TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS script_versions (
    id TEXT PRIMARY KEY, script_id TEXT NOT NULL, version INTEGER NOT NULL, content TEXT NOT NULL, checksum TEXT NOT NULL,
    compatibility_json TEXT NOT NULL DEFAULT '{}', params_schema_json TEXT NOT NULL DEFAULT '{}', dependencies_json TEXT NOT NULL DEFAULT '[]',
    timeout_seconds INTEGER NOT NULL DEFAULT 900, risk_level TEXT NOT NULL DEFAULT 'medium', source_type TEXT NOT NULL DEFAULT 'editor',
    source_path TEXT NOT NULL DEFAULT '', validation_json TEXT NOT NULL DEFAULT '{}', published_at TEXT, created_at TEXT NOT NULL,
    UNIQUE(script_id, version), FOREIGN KEY(script_id) REFERENCES scripts(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS script_assignments (
    id TEXT PRIMARY KEY, scope_type TEXT NOT NULL, scope_name TEXT NOT NULL, script_id TEXT NOT NULL, version_id TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'include', enabled INTEGER NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 100,
    params_json TEXT NOT NULL DEFAULT '{}', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    FOREIGN KEY(script_id) REFERENCES scripts(id) ON DELETE CASCADE,
    FOREIGN KEY(version_id) REFERENCES script_versions(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS script_assignments_scope_idx ON script_assignments(scope_type, scope_name)`,
  `CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL, target_json TEXT NOT NULL DEFAULT '{}', status TEXT NOT NULL DEFAULT 'queued',
    progress INTEGER NOT NULL DEFAULT 0, config_json TEXT NOT NULL DEFAULT '{}', message TEXT NOT NULL DEFAULT '',
    started_at TEXT, finished_at TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS job_nodes (
    id TEXT PRIMARY KEY, job_id TEXT NOT NULL, node TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'queued', stage TEXT NOT NULL DEFAULT '',
    progress INTEGER NOT NULL DEFAULT 0, message TEXT NOT NULL DEFAULT '', started_at TEXT, finished_at TEXT,
    FOREIGN KEY(job_id) REFERENCES jobs(id) ON DELETE CASCADE
  )`,
  `CREATE INDEX IF NOT EXISTS job_nodes_job_idx ON job_nodes(job_id)`,
  `CREATE TABLE IF NOT EXISTS script_runs (
    id TEXT PRIMARY KEY, job_id TEXT NOT NULL, node TEXT NOT NULL, script_id TEXT, version_id TEXT, state TEXT NOT NULL DEFAULT 'queued',
    exit_code INTEGER, stdout TEXT NOT NULL DEFAULT '', stderr TEXT NOT NULL DEFAULT '', started_at TEXT, finished_at TEXT,
    FOREIGN KEY(job_id) REFERENCES jobs(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value_json TEXT NOT NULL, updated_at TEXT NOT NULL)`
];

function now() {
  return new Date().toISOString();
}

function parseJson(value, fallback) {
  try { return JSON.parse(value); } catch { return fallback; }
}

function mapWorkflow(row) {
  return row && { id: row.id, name: row.name, type: row.type, status: row.status, currentStage: row.current_stage, templateId: row.template_id || "", config: parseJson(row.config_json, {}), createdAt: row.created_at, updatedAt: row.updated_at };
}

function mapNodePlan(row) {
  const nodeGroups = parseJson(row.node_groups_json || "[]", []);
  const compatibleGroups = nodeGroups.length ? nodeGroups : normalizeNodeGroups(row.node_group);
  return row && {
    id: row.id, workflowId: row.workflow_id, hostname: row.hostname, purpose: row.purpose, nodeGroups: compatibleGroups, nodeGroup: compatibleGroups.join(","),
    ipAddress: row.ip_address, pxeMac: row.pxe_mac, bmcAddress: row.bmc_address, bmcUserRef: row.bmc_user_ref,
    bmcPasswordRef: row.bmc_password_ref, rootPasswordRef: row.root_password_ref, bmcPrivilege: row.bmc_privilege,
    bmcMethod: row.bmc_method || "ipmi", bmcCredentialConfigured: Boolean(row.bmc_credential_configured), rootCredentialConfigured: Boolean(row.root_credential_configured),
    bootMode: row.boot_mode, hardware: parseJson(row.hardware_json, {}), validation: parseJson(row.validation_json, {}),
    createdAt: row.created_at, updatedAt: row.updated_at
  };
}

function mapNodeGroup(row) {
  return row ? { id: row.id, name: row.name, purpose: row.purpose, memberExpression: row.member_expression, builtin: Boolean(row.builtin), syncStatus: row.sync_status, createdAt: row.created_at, updatedAt: row.updated_at } : null;
}

function mapImage(row) {
  return row && { id: row.id, name: row.name, osFamily: row.os_family, version: row.version, arch: row.arch, sourcePath: row.source_path, profileName: row.profile_name, status: row.status, checksum: row.checksum, createdAt: row.created_at, updatedAt: row.updated_at };
}

function mapTemplate(row) {
  return row && { id: row.id, name: row.name, imageId: row.image_id || "", profileName: row.profile_name, timezone: row.timezone, partitioning: row.partitioning, packages: parseJson(row.packages_json, []), services: parseJson(row.services_json, []), syncFiles: parseJson(row.syncfiles_json || "[]", []), kickstartCustom: row.kickstart_custom, status: row.status, version: row.version, createdAt: row.created_at, updatedAt: row.updated_at };
}

function mapVersion(row) {
  return row && { id: row.id, scriptId: row.script_id, version: row.version, content: row.content, checksum: row.checksum, compatibility: parseJson(row.compatibility_json, {}), paramsSchema: parseJson(row.params_schema_json, {}), dependencies: parseJson(row.dependencies_json, []), timeoutSeconds: row.timeout_seconds, riskLevel: row.risk_level, sourceType: row.source_type, sourcePath: row.source_path, validation: parseJson(row.validation_json, {}), publishedAt: row.published_at || "", createdAt: row.created_at };
}

function mapScript(row, currentVersion = null) {
  return row && { id: row.id, slug: row.slug, name: row.name, category: row.category, language: row.language, stage: row.stage, description: row.description, status: row.status, currentVersionId: row.current_version_id || "", currentVersion, createdAt: row.created_at, updatedAt: row.updated_at };
}

function friendlyConstraint(error) {
  const message = String(error?.message || error);
  if (message.includes("node_plans.pxe_mac")) return new Error("PXE MAC 已存在，不能重复绑定节点。");
  if (message.includes("node_plans.hostname")) return new Error("主机名已存在，不能重复规划。");
  if (message.includes("node_plans.ip_address")) return new Error("IP 地址已存在，不能重复规划。");
  if (message.includes("node_plans.bmc_address")) return new Error("IPMI/BMC IP 已存在，不能重复绑定节点。");
  if (message.includes("UNIQUE constraint failed")) return new Error("同名记录已经存在。");
  return error;
}

export function createPlatformDatabase(databasePath) {
  mkdirSync(path.dirname(databasePath), { recursive: true });
  const db = new DatabaseSync(databasePath);
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("BEGIN");
  try {
    for (const migration of migrations) db.exec(migration);
    const templateColumns = db.prepare("PRAGMA table_info(install_templates)").all().map((column) => column.name);
    if (!templateColumns.includes("syncfiles_json")) db.exec("ALTER TABLE install_templates ADD COLUMN syncfiles_json TEXT NOT NULL DEFAULT '[]'");
    const nodePlanColumns = db.prepare("PRAGMA table_info(node_plans)").all().map((column) => column.name);
    if (!nodePlanColumns.includes("node_groups_json")) db.exec("ALTER TABLE node_plans ADD COLUMN node_groups_json TEXT NOT NULL DEFAULT '[]'");
    if (!nodePlanColumns.includes("bmc_method")) db.exec("ALTER TABLE node_plans ADD COLUMN bmc_method TEXT NOT NULL DEFAULT 'ipmi'");
    if (!nodePlanColumns.includes("bmc_credential_configured")) db.exec("ALTER TABLE node_plans ADD COLUMN bmc_credential_configured INTEGER NOT NULL DEFAULT 0");
    if (!nodePlanColumns.includes("root_credential_configured")) db.exec("ALTER TABLE node_plans ADD COLUMN root_credential_configured INTEGER NOT NULL DEFAULT 0");
    const seeded = db.prepare("SELECT value_json FROM settings WHERE key='default_node_groups_seeded'").get();
    if (!seeded) {
      const timestamp = now();
      const insert = db.prepare("INSERT OR IGNORE INTO node_groups (id,name,purpose,member_expression,builtin,sync_status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)");
      for (const [name, purpose] of Object.entries(defaultNodeGroups)) insert.run(randomUUID(), name, purpose, "", 1, "pending", timestamp, timestamp);
      db.prepare("INSERT INTO settings (key,value_json,updated_at) VALUES (?,?,?)").run("default_node_groups_seeded", JSON.stringify(true), timestamp);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    db.close();
    throw error;
  }

  const api = {
    close: () => db.close(),
    createWorkflow(input) {
      const id = randomUUID();
      const timestamp = now();
      db.prepare("INSERT INTO workflows (id,name,type,status,current_stage,template_id,config_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)").run(id, input.name, input.type, input.status || "draft", input.currentStage || 1, input.templateId || null, JSON.stringify(input.config || {}), timestamp, timestamp);
      return api.getWorkflow(id);
    },
    getWorkflow(id) { return mapWorkflow(db.prepare("SELECT * FROM workflows WHERE id=?").get(id)); },
    listWorkflows() { return db.prepare("SELECT * FROM workflows ORDER BY updated_at DESC").all().map(mapWorkflow); },
    updateWorkflow(id, input) {
      const current = api.getWorkflow(id);
      if (!current) return null;
      db.prepare("UPDATE workflows SET name=?,type=?,status=?,current_stage=?,template_id=?,config_json=?,updated_at=? WHERE id=?").run(input.name ?? current.name, input.type ?? current.type, input.status ?? current.status, input.currentStage ?? current.currentStage, (input.templateId ?? current.templateId) || null, JSON.stringify(input.config ?? current.config), now(), id);
      return api.getWorkflow(id);
    },
    createNodeGroup(input) {
      const name = String(input.name || "");
      const errors = validateNodeGroupName(name);
      if (errors.length) throw new Error(errors.join(" "));
      if (db.prepare("SELECT 1 FROM node_plans WHERE hostname=?").get(name)) throw new Error("节点组名不能与节点主机名同名。");
      const id = randomUUID(); const timestamp = now();
      try {
        db.prepare("INSERT INTO node_groups (id,name,purpose,member_expression,builtin,sync_status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)").run(id, name, String(input.purpose || "").trim(), String(input.memberExpression || "").trim(), input.builtin ? 1 : 0, input.syncStatus || "pending", timestamp, timestamp);
      } catch (error) { throw friendlyConstraint(error); }
      return api.getNodeGroup(id);
    },
    getNodeGroup(id) { return mapNodeGroup(db.prepare("SELECT * FROM node_groups WHERE id=?").get(id)); },
    getNodeGroupByName(name) { return mapNodeGroup(db.prepare("SELECT * FROM node_groups WHERE name=?").get(name)); },
    listNodeGroups() { return db.prepare("SELECT * FROM node_groups ORDER BY name").all().map(mapNodeGroup); },
    updateNodeGroup(id, input) {
      const current = api.getNodeGroup(id); if (!current) return null;
      const name = input.name ?? current.name;
      const errors = validateNodeGroupName(name); if (errors.length) throw new Error(errors.join(" "));
      if (db.prepare("SELECT 1 FROM node_plans WHERE hostname=?").get(name)) throw new Error("节点组名不能与节点主机名同名。");
      const affectedNodes = name === current.name ? [] : api.listNodePlans().filter((node) => node.nodeGroups.includes(current.name));
      const affectedAssignments = name === current.name ? 0 : Number(db.prepare("SELECT COUNT(*) AS count FROM script_assignments WHERE scope_type='group' AND scope_name=?").get(current.name)?.count || 0);
      db.exec("BEGIN IMMEDIATE");
      try {
        const timestamp = now();
        db.prepare("UPDATE node_groups SET name=?,purpose=?,member_expression=?,sync_status=?,updated_at=? WHERE id=?").run(name, input.purpose ?? current.purpose, input.memberExpression ?? current.memberExpression, input.syncStatus ?? current.syncStatus, timestamp, id);
        if (name !== current.name) {
          const updatePlan = db.prepare("UPDATE node_plans SET node_group=?,node_groups_json=?,updated_at=? WHERE id=?");
          for (const node of affectedNodes) {
            const renamedGroups = node.nodeGroups.map((group) => group === current.name ? name : group);
            updatePlan.run(renamedGroups.join(","), JSON.stringify(renamedGroups), timestamp, node.id);
          }
          db.prepare("UPDATE script_assignments SET scope_name=?,updated_at=? WHERE scope_type='group' AND scope_name=?").run(name, timestamp, current.name);
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw friendlyConstraint(error);
      }
      return { ...api.getNodeGroup(id), renamedFrom: name === current.name ? "" : current.name, affectedNodeCount: affectedNodes.length, affectedAssignmentCount: affectedAssignments };
    },
    deleteNodeGroup(id) {
      const group = api.getNodeGroup(id); if (!group) return false;
      const usedBy = api.listNodePlans().filter((node) => node.nodeGroups.includes(group.name));
      if (usedBy.length) throw new Error(`节点组仍被 ${usedBy.length} 个节点使用，请先解除分配。`);
      return db.prepare("DELETE FROM node_groups WHERE id=?").run(id).changes > 0;
    },
    createNodePlan(input) {
      for (const key of ["rootPassword", "bmcPassword", "ipmiPassword", "password"]) if (input[key]) throw new Error("节点规划不能保存明文密码。");
      const id = randomUUID();
      const timestamp = now();
      const nodeGroups = normalizeNodeGroups(input.nodeGroups ?? input.nodeGroup);
      if (api.getNodeGroupByName(input.hostname)) throw new Error("主机名不能与节点组同名。");
      const missingGroups = nodeGroups.filter((name) => !api.getNodeGroupByName(name));
      if (missingGroups.length) throw new Error(`节点组不存在：${missingGroups.join("、")}。`);
      try {
        db.prepare(`INSERT INTO node_plans (id,workflow_id,hostname,purpose,node_group,node_groups_json,ip_address,pxe_mac,bmc_address,bmc_user_ref,bmc_password_ref,root_password_ref,bmc_privilege,bmc_method,bmc_credential_configured,root_credential_configured,boot_mode,hardware_json,validation_json,created_at,updated_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, input.workflowId, input.hostname, input.purpose || "", nodeGroups.join(","), JSON.stringify(nodeGroups), input.ipAddress, normalizeMac(input.pxeMac), input.bmcAddress || "", input.bmcUserRef || "", input.bmcPasswordRef || "", input.rootPasswordRef || "", input.bmcPrivilege || "operator", input.bmcMethod || "ipmi", input.bmcCredentialConfigured ? 1 : 0, input.rootCredentialConfigured ? 1 : 0, input.bootMode || "uefi", JSON.stringify(input.hardware || {}), JSON.stringify(input.validation || {}), timestamp, timestamp);
      } catch (error) { throw friendlyConstraint(error); }
      return api.getNodePlan(id);
    },
    getNodePlan(id) { return mapNodePlan(db.prepare("SELECT * FROM node_plans WHERE id=?").get(id)); },
    listNodePlans(workflowId = "") {
      const rows = workflowId ? db.prepare("SELECT * FROM node_plans WHERE workflow_id=? ORDER BY hostname").all(workflowId) : db.prepare("SELECT * FROM node_plans ORDER BY hostname").all();
      return rows.map(mapNodePlan);
    },
    updateNodePlan(id, input) {
      const current = api.getNodePlan(id);
      if (!current) return null;
      for (const key of ["rootPassword", "bmcPassword", "ipmiPassword", "password"]) if (input[key]) throw new Error("节点规划不能保存明文密码。");
      const nodeGroups = normalizeNodeGroups(input.nodeGroups ?? input.nodeGroup ?? current.nodeGroups);
      const hostname = input.hostname ?? current.hostname;
      const conflictingGroup = api.getNodeGroupByName(hostname);
      if (conflictingGroup) throw new Error("主机名不能与节点组同名。");
      const missingGroups = nodeGroups.filter((name) => !api.getNodeGroupByName(name));
      if (missingGroups.length) throw new Error(`节点组不存在：${missingGroups.join("、")}。`);
      try {
        db.prepare(`UPDATE node_plans SET hostname=?,purpose=?,node_group=?,node_groups_json=?,ip_address=?,pxe_mac=?,bmc_address=?,bmc_user_ref=?,bmc_password_ref=?,root_password_ref=?,bmc_privilege=?,bmc_method=?,bmc_credential_configured=?,root_credential_configured=?,boot_mode=?,hardware_json=?,validation_json=?,updated_at=? WHERE id=?`).run(
          hostname, input.purpose ?? current.purpose, nodeGroups.join(","), JSON.stringify(nodeGroups), input.ipAddress ?? current.ipAddress, normalizeMac(input.pxeMac ?? current.pxeMac), input.bmcAddress ?? current.bmcAddress, input.bmcUserRef ?? current.bmcUserRef, input.bmcPasswordRef ?? current.bmcPasswordRef, input.rootPasswordRef ?? current.rootPasswordRef, input.bmcPrivilege ?? current.bmcPrivilege, input.bmcMethod ?? current.bmcMethod, (input.bmcCredentialConfigured ?? current.bmcCredentialConfigured) ? 1 : 0, (input.rootCredentialConfigured ?? current.rootCredentialConfigured) ? 1 : 0, input.bootMode ?? current.bootMode, JSON.stringify(input.hardware ?? current.hardware), JSON.stringify(input.validation ?? current.validation), now(), id
        );
      } catch (error) { throw friendlyConstraint(error); }
      return api.getNodePlan(id);
    },
    deleteNodePlan(id) { return db.prepare("DELETE FROM node_plans WHERE id=?").run(id).changes > 0; },
    createNodePlans(items) {
      const created = [];
      db.exec("BEGIN");
      try {
        for (const item of items) created.push(api.createNodePlan(item));
        db.exec("COMMIT");
        return created;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
    createImage(input) {
      const id = randomUUID(); const timestamp = now();
      db.prepare("INSERT INTO os_images (id,name,os_family,version,arch,source_path,profile_name,status,checksum,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(id, input.name, input.osFamily, input.version, input.arch, input.sourcePath, input.profileName, input.status || "ready", input.checksum || "", timestamp, timestamp);
      return api.getImage(id);
    },
    getImage(id) { return mapImage(db.prepare("SELECT * FROM os_images WHERE id=?").get(id)); },
    listImages() { return db.prepare("SELECT * FROM os_images ORDER BY name").all().map(mapImage); },
    deleteImage(id) { return db.prepare("DELETE FROM os_images WHERE id=?").run(id).changes > 0; },
    createTemplate(input) {
      const id = randomUUID(); const timestamp = now();
      db.prepare("INSERT INTO install_templates (id,name,image_id,profile_name,timezone,partitioning,packages_json,services_json,syncfiles_json,kickstart_custom,status,version,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(id, input.name, input.imageId || null, input.profileName, input.timezone, input.partitioning, JSON.stringify(input.packages || []), JSON.stringify(input.services || []), JSON.stringify(input.syncFiles || []), input.kickstartCustom || "", input.status || "draft", input.version || 1, timestamp, timestamp);
      return api.getTemplate(id);
    },
    getTemplate(id) { return mapTemplate(db.prepare("SELECT * FROM install_templates WHERE id=?").get(id)); },
    listTemplates() { return db.prepare("SELECT * FROM install_templates ORDER BY updated_at DESC").all().map(mapTemplate); },
    updateTemplate(id, input) {
      const current = api.getTemplate(id); if (!current) return null;
      db.prepare("UPDATE install_templates SET name=?,image_id=?,profile_name=?,timezone=?,partitioning=?,packages_json=?,services_json=?,syncfiles_json=?,kickstart_custom=?,status=?,version=?,updated_at=? WHERE id=?").run(input.name ?? current.name, (input.imageId ?? current.imageId) || null, input.profileName ?? current.profileName, input.timezone ?? current.timezone, input.partitioning ?? current.partitioning, JSON.stringify(input.packages ?? current.packages), JSON.stringify(input.services ?? current.services), JSON.stringify(input.syncFiles ?? current.syncFiles), input.kickstartCustom ?? current.kickstartCustom, input.status ?? current.status, input.version ?? current.version, now(), id);
      return api.getTemplate(id);
    },
    deleteTemplate(id) { return db.prepare("DELETE FROM install_templates WHERE id=?").run(id).changes > 0; },
    createScript(input) {
      const id = randomUUID(); const timestamp = now();
      db.prepare("INSERT INTO scripts (id,slug,name,category,language,stage,description,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)").run(id, input.slug, input.name, input.category, input.language, input.stage, input.description || "", input.status || "draft", timestamp, timestamp);
      return api.getScript(id);
    },
    getScript(id) {
      const row = db.prepare("SELECT * FROM scripts WHERE id=?").get(id);
      if (!row) return null;
      const currentVersion = row.current_version_id ? mapVersion(db.prepare("SELECT * FROM script_versions WHERE id=?").get(row.current_version_id)) : null;
      return mapScript(row, currentVersion);
    },
    listScripts() {
      return db.prepare("SELECT * FROM scripts ORDER BY category,name").all().map((row) => mapScript(row, row.current_version_id ? mapVersion(db.prepare("SELECT * FROM script_versions WHERE id=?").get(row.current_version_id)) : null));
    },
    updateScript(id, input) {
      const current = api.getScript(id); if (!current) return null;
      db.prepare("UPDATE scripts SET slug=?,name=?,category=?,language=?,stage=?,description=?,status=?,updated_at=? WHERE id=?").run(input.slug ?? current.slug, input.name ?? current.name, input.category ?? current.category, input.language ?? current.language, input.stage ?? current.stage, input.description ?? current.description, input.status ?? current.status, now(), id);
      return api.getScript(id);
    },
    deleteScript(id) { return db.prepare("DELETE FROM scripts WHERE id=?").run(id).changes > 0; },
    createScriptVersion(scriptId, input) {
      const id = randomUUID(); const timestamp = now();
      db.prepare(`INSERT INTO script_versions (id,script_id,version,content,checksum,compatibility_json,params_schema_json,dependencies_json,timeout_seconds,risk_level,source_type,source_path,validation_json,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, scriptId, input.version, input.content, input.checksum || "", JSON.stringify(input.compatibility || {}), JSON.stringify(input.paramsSchema || {}), JSON.stringify(input.dependencies || []), input.timeoutSeconds || 900, input.riskLevel || "medium", input.sourceType || "editor", input.sourcePath || "", JSON.stringify(input.validation || {}), timestamp);
      return mapVersion(db.prepare("SELECT * FROM script_versions WHERE id=?").get(id));
    },
    listScriptVersions(scriptId) { return db.prepare("SELECT * FROM script_versions WHERE script_id=? ORDER BY version DESC").all(scriptId).map(mapVersion); },
    updateScriptVersion(id, input) {
      const row = db.prepare("SELECT * FROM script_versions WHERE id=?").get(id);
      if (!row) return null;
      if (row.published_at) throw new Error("已发布版本不可修改，请创建新版本。");
      const current = mapVersion(row);
      db.prepare("UPDATE script_versions SET content=?,checksum=?,compatibility_json=?,params_schema_json=?,dependencies_json=?,timeout_seconds=?,risk_level=?,source_type=?,source_path=?,validation_json=? WHERE id=?").run(input.content ?? current.content, input.checksum ?? current.checksum, JSON.stringify(input.compatibility ?? current.compatibility), JSON.stringify(input.paramsSchema ?? current.paramsSchema), JSON.stringify(input.dependencies ?? current.dependencies), input.timeoutSeconds ?? current.timeoutSeconds, input.riskLevel ?? current.riskLevel, input.sourceType ?? current.sourceType, input.sourcePath ?? current.sourcePath, JSON.stringify(input.validation ?? current.validation), id);
      return mapVersion(db.prepare("SELECT * FROM script_versions WHERE id=?").get(id));
    },
    publishScriptVersion(scriptId, versionId) {
      const timestamp = now();
      db.exec("BEGIN");
      try {
        db.prepare("UPDATE script_versions SET published_at=? WHERE id=? AND script_id=?").run(timestamp, versionId, scriptId);
        db.prepare("UPDATE scripts SET current_version_id=?,status='published',updated_at=? WHERE id=?").run(versionId, timestamp, scriptId);
        db.exec("COMMIT");
      } catch (error) { db.exec("ROLLBACK"); throw error; }
      return api.getScript(scriptId);
    },
    createAssignment(input) {
      const id = randomUUID(); const timestamp = now();
      db.prepare("INSERT INTO script_assignments (id,scope_type,scope_name,script_id,version_id,mode,enabled,sort_order,params_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(id, input.scopeType, input.scopeName, input.scriptId, input.versionId, input.mode || "include", input.enabled === false ? 0 : 1, input.sortOrder || 100, JSON.stringify(input.params || {}), timestamp, timestamp);
      return api.getAssignment(id);
    },
    getAssignment(id) {
      const row = db.prepare("SELECT * FROM script_assignments WHERE id=?").get(id);
      return row && { id: row.id, scopeType: row.scope_type, scopeName: row.scope_name, scriptId: row.script_id, versionId: row.version_id, mode: row.mode, enabled: Boolean(row.enabled), sortOrder: row.sort_order, params: parseJson(row.params_json, {}), createdAt: row.created_at, updatedAt: row.updated_at };
    },
    listAssignments() { return db.prepare("SELECT * FROM script_assignments ORDER BY scope_type,scope_name,sort_order").all().map((row) => api.getAssignment(row.id)); },
    updateAssignment(id, input) {
      const current = api.getAssignment(id); if (!current) return null;
      db.prepare("UPDATE script_assignments SET scope_type=?,scope_name=?,script_id=?,version_id=?,mode=?,enabled=?,sort_order=?,params_json=?,updated_at=? WHERE id=?").run(input.scopeType ?? current.scopeType, input.scopeName ?? current.scopeName, input.scriptId ?? current.scriptId, input.versionId ?? current.versionId, input.mode ?? current.mode, (input.enabled ?? current.enabled) ? 1 : 0, input.sortOrder ?? current.sortOrder, JSON.stringify(input.params ?? current.params), now(), id);
      return api.getAssignment(id);
    },
    deleteAssignment(id) { return db.prepare("DELETE FROM script_assignments WHERE id=?").run(id).changes > 0; },
    createJob(input) {
      const id = randomUUID(); const timestamp = now();
      db.prepare("INSERT INTO jobs (id,type,name,target_json,status,progress,config_json,message,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)").run(id, input.type, input.name, JSON.stringify(input.target || {}), input.status || "queued", input.progress || 0, JSON.stringify(input.config || {}), input.message || "", input.createdBy || "system", timestamp, timestamp);
      for (const node of input.nodes || []) db.prepare("INSERT INTO job_nodes (id,job_id,node) VALUES (?,?,?)").run(randomUUID(), id, node);
      return api.getJob(id);
    },
    getJob(id) {
      const row = db.prepare("SELECT * FROM jobs WHERE id=?").get(id); if (!row) return null;
      const nodes = db.prepare("SELECT * FROM job_nodes WHERE job_id=? ORDER BY node").all(id).map((item) => ({ id: item.id, node: item.node, state: item.state, stage: item.stage, progress: item.progress, message: item.message, startedAt: item.started_at || "", finishedAt: item.finished_at || "" }));
      return { id: row.id, type: row.type, name: row.name, target: parseJson(row.target_json, {}), status: row.status, progress: row.progress, config: parseJson(row.config_json, {}), message: row.message, startedAt: row.started_at || "", finishedAt: row.finished_at || "", createdBy: row.created_by, createdAt: row.created_at, updatedAt: row.updated_at, nodes };
    },
    listJobs(limit = 50) { return db.prepare("SELECT id FROM jobs ORDER BY created_at DESC LIMIT ?").all(Math.min(Math.max(Number(limit) || 50, 1), 200)).map(({ id }) => api.getJob(id)); },
    updateJob(id, input) {
      const current = api.getJob(id); if (!current) return null;
      db.prepare("UPDATE jobs SET status=?,progress=?,message=?,started_at=?,finished_at=?,updated_at=? WHERE id=?").run(input.status ?? current.status, input.progress ?? current.progress, input.message ?? current.message, (input.startedAt ?? current.startedAt) || null, (input.finishedAt ?? current.finishedAt) || null, now(), id);
      return api.getJob(id);
    },
    updateJobNodes(jobId, input) {
      db.prepare("UPDATE job_nodes SET state=?,stage=?,progress=?,message=?,started_at=COALESCE(started_at,?),finished_at=? WHERE job_id=?").run(input.state || "running", input.stage || "", input.progress || 0, input.message || "", input.startedAt || now(), input.finishedAt || null, jobId);
      return api.getJob(jobId);
    },
    dashboard() {
      return {
        workflows: Number(db.prepare("SELECT count(*) AS count FROM workflows").get().count),
        nodePlans: Number(db.prepare("SELECT count(*) AS count FROM node_plans").get().count),
        templates: Number(db.prepare("SELECT count(*) AS count FROM install_templates").get().count),
        scripts: Number(db.prepare("SELECT count(*) AS count FROM scripts WHERE status='published'").get().count),
        activeJobs: Number(db.prepare("SELECT count(*) AS count FROM jobs WHERE status IN ('queued','running')").get().count)
      };
    }
  };
  return api;
}

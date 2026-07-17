import { createHash } from "node:crypto";
import type { Queryable } from "../../db/pool.js";
import { AppError } from "../../shared/errors.js";
import { BUILTIN_BASELINES, BUILTIN_BASELINE_SEED } from "./builtin-baselines.js";
import { installerTypeForFamily, type InstallerType } from "./installer-types.js";
import { effectivePolicyNodes, resolvePolicyScripts, type PolicyNode, type ScriptPolicyRule } from "./script-policies.js";

type TransactionClient = Queryable & { release: () => void };
type TransactionPool = Queryable & { connect: () => Promise<TransactionClient> };

function text(value: unknown) { return String(value ?? ""); }
function iso(value: unknown) { return value instanceof Date ? value.toISOString() : text(value); }
function list(value: unknown): string[] { return Array.isArray(value) ? value.map(text) : []; }

export type ImageInput = {
  name: string;
  osFamily: string;
  version: string;
  arch: string;
  sourcePath: string;
  profileName: string;
  checksum?: string;
  status?: "draft" | "importing" | "ready" | "invalid" | "disabled";
};

export type ImageUpdateInput = ImageInput;

export type TemplateInput = {
  name: string;
  imageId: string;
  installerType: InstallerType;
  timezone: string;
  partitioning: string;
  packages: string[];
  services: string[];
  syncFiles: string[];
  customConfig?: string;
};

export type ScriptInput = {
  slug: string;
  name: string;
  category?: "prescript" | "postscript";
  language: "bash" | "python";
  stage: "pre" | "post" | "firstboot";
  description?: string;
  content: string;
  checksum: string;
  timeoutSeconds?: number;
  riskLevel?: "low" | "medium" | "high";
  validation?: Record<string, unknown>;
};

export type ScriptBindingInput = {
  scopeType: "node" | "group" | "template";
  scopeName: string;
  scriptId: string;
  versionId: string;
  mode?: "include" | "exclude";
  enabled?: boolean;
  sortOrder?: number;
  params?: Record<string, unknown>;
};

export type ScriptPolicyInput = {
  name: string;
  description?: string;
  scopeType: "global" | "group" | "node";
  priority?: number;
  enabled?: boolean;
  groupNames?: string[];
  nodeNames?: string[];
  excludedNodeNames?: string[];
  scripts: Array<{ scriptId: string; versionId: string; sortOrder?: number; params?: Record<string,unknown> }>;
};

async function defaultClusterId(queryable: Queryable) {
  const result = await queryable.query("SELECT id FROM clusters WHERE name='default-cluster'");
  const id = text(result.rows[0]?.id);
  if (!id) throw new Error("未找到默认集群");
  return id;
}

function mapVersion(row: Record<string, unknown> | undefined | null) {
  if (!row?.id) return null;
  return {
    id: text(row.id), version: Number(row.version || 0), content: text(row.content), checksum: text(row.checksum),
    riskLevel: text(row.risk_level), publishedAt: iso(row.published_at), timeoutSeconds: Number(row.timeout_seconds || 900)
  };
}

export function createCatalogRepository(pool: TransactionPool) {
  async function ensureDefaultScriptPolicy(client: Queryable,clusterId: string) {
    const result = await client.query(`INSERT INTO script_policies
      (cluster_id,name,description,scope_type,priority,enabled,is_default,sync_status)
      VALUES ($1,'全局默认安装策略','没有命中特定节点策略时，PXE 安装仅执行此策略中的脚本。','global',0,true,true,'pending')
      ON CONFLICT DO NOTHING RETURNING id`,[clusterId]);
    if (result.rows[0]?.id) return text(result.rows[0].id);
    const existing = await client.query("SELECT id FROM script_policies WHERE cluster_id=$1 AND is_default=true",[clusterId]);
    const id = text(existing.rows[0]?.id);
    if (!id) throw new Error("无法初始化全局默认脚本策略。");
    return id;
  }

  async function bindDefaultBaselines(client: Queryable, clusterId: string, templateId: string) {
    void templateId;
    const policyId = await ensureDefaultScriptPolicy(client,clusterId);
    for (const baseline of BUILTIN_BASELINES.filter((item) => item.defaultForTemplates)) {
      const selected = await client.query(`SELECT s.id AS script_id,v.id AS version_id
        FROM scripts s
        JOIN LATERAL (
          SELECT id FROM script_versions
          WHERE script_id=s.id AND published_at IS NOT NULL
          ORDER BY version DESC LIMIT 1
        ) v ON true
        WHERE s.cluster_id=$1 AND s.slug=$2 AND s.status='published'`, [clusterId,baseline.slug]);
      const scriptId = text(selected.rows[0]?.script_id);
      const versionId = text(selected.rows[0]?.version_id);
      if (!scriptId || !versionId) continue;
      await client.query(`INSERT INTO script_policy_scripts
        (policy_id,script_id,script_version_id,sort_order,parameters,enabled)
        VALUES ($1::uuid,$2::uuid,$3::uuid,$4,'{}'::jsonb,true)
        ON CONFLICT (policy_id,script_id) DO UPDATE SET
          script_version_id=EXCLUDED.script_version_id,sort_order=EXCLUDED.sort_order,enabled=true,updated_at=now()`,
      [policyId,scriptId,versionId,baseline.sortOrder]);
    }
  }

  async function policyNodes(clusterId: string): Promise<PolicyNode[]> {
    const result = await pool.query(`SELECT n.id,n.name,
      COALESCE(array_agg(DISTINCT g.name ORDER BY g.name) FILTER (WHERE g.name IS NOT NULL),'{}') AS groups
      FROM nodes n
      LEFT JOIN node_group_memberships gm ON gm.node_id=n.id
      LEFT JOIN node_groups g ON g.id=gm.group_id
      WHERE n.cluster_id=$1
      GROUP BY n.id,n.name ORDER BY n.name`,[clusterId]);
    return result.rows.map((row) => ({ id:text(row.id),name:text(row.name),groups:list(row.groups) }));
  }

  async function loadPolicyRules(clusterId: string): Promise<ScriptPolicyRule[]> {
    const [policies,targets,scripts] = await Promise.all([
      pool.query(`SELECT id,name,description,scope_type,priority,enabled,is_default,sync_status,last_applied_at,last_error,created_at,updated_at
        FROM script_policies WHERE cluster_id=$1 ORDER BY is_default DESC,priority,name`,[clusterId]),
      pool.query(`SELECT pt.policy_id,pt.target_type,pt.mode,
        CASE pt.target_type WHEN 'group' THEN g.name ELSE n.name END AS target_name
        FROM script_policy_targets pt
        JOIN script_policies p ON p.id=pt.policy_id
        LEFT JOIN node_groups g ON pt.target_type='group' AND g.id=pt.target_id
        LEFT JOIN nodes n ON pt.target_type='node' AND n.id=pt.target_id
        WHERE p.cluster_id=$1`,[clusterId]),
      pool.query(`SELECT ps.policy_id,s.id AS script_id,s.name AS script_name,s.slug,s.language,s.stage,
        v.id AS version_id,v.version,v.content,v.checksum,ps.sort_order,ps.parameters
        FROM script_policy_scripts ps
        JOIN script_policies p ON p.id=ps.policy_id
        JOIN scripts s ON s.id=ps.script_id
        JOIN script_versions v ON v.id=ps.script_version_id AND v.script_id=s.id
        WHERE p.cluster_id=$1 AND ps.enabled=true AND s.status='published' AND v.published_at IS NOT NULL
        ORDER BY ps.sort_order,s.name`,[clusterId])
    ]);
    return policies.rows.map((row) => ({
      id:text(row.id),name:text(row.name),description:text(row.description),scopeType:text(row.scope_type) as ScriptPolicyRule["scopeType"],
      priority:Number(row.priority || 0),enabled:Boolean(row.enabled),isDefault:Boolean(row.is_default),
      syncStatus:text(row.sync_status),lastAppliedAt:iso(row.last_applied_at),lastError:text(row.last_error),createdAt:iso(row.created_at),updatedAt:iso(row.updated_at),
      groupNames:targets.rows.filter((item) => text(item.policy_id) === text(row.id) && item.target_type === "group").map((item) => text(item.target_name)).filter(Boolean),
      nodeNames:targets.rows.filter((item) => text(item.policy_id) === text(row.id) && item.target_type === "node" && item.mode === "include").map((item) => text(item.target_name)).filter(Boolean),
      excludedNodeNames:targets.rows.filter((item) => text(item.policy_id) === text(row.id) && item.target_type === "node" && item.mode === "exclude").map((item) => text(item.target_name)).filter(Boolean),
      scripts:scripts.rows.filter((item) => text(item.policy_id) === text(row.id)).map((item) => ({
        scriptId:text(item.script_id),scriptName:text(item.script_name),versionId:text(item.version_id),version:Number(item.version || 0),slug:text(item.slug),
        language:text(item.language),stage:text(item.stage),sortOrder:Number(item.sort_order || 100),content:text(item.content),checksum:text(item.checksum),
        params:(item.parameters && typeof item.parameters === "object" ? item.parameters : {}) as Record<string,unknown>
      }))
    }));
  }

  async function markMaterializationsStale(client: Queryable) {
    await client.query(`UPDATE install_template_materializations m SET status='stale',error_message='',updated_at=now()
      FROM install_template_versions v,install_templates t
      WHERE m.template_version_id=v.id AND v.template_id=t.id AND v.version=t.current_version AND m.status IN ('ready','failed')`);
  }

  async function savePolicyTargetsAndScripts(client: Queryable,clusterId: string,policyId: string,input: ScriptPolicyInput) {
    const groupNames = Array.from(new Set((input.groupNames || []).map((item) => item.trim()).filter(Boolean)));
    const nodeNames = Array.from(new Set((input.nodeNames || []).map((item) => item.trim()).filter(Boolean)));
    const excludedNodeNames = Array.from(new Set((input.excludedNodeNames || []).map((item) => item.trim()).filter(Boolean)));
    if (input.scopeType === "global" && (groupNames.length || nodeNames.length || excludedNodeNames.length)) {
      throw new AppError(422,"SCRIPT_POLICY_GLOBAL_TARGETS","全局默认策略不能设置范围对象。");
    }
    if (input.scopeType !== "global" && !groupNames.length && !nodeNames.length) {
      throw new AppError(422,"SCRIPT_POLICY_TARGET_REQUIRED","节点组或节点策略至少需要选择一个节点组或节点。");
    }
    if (!input.scripts.length) throw new AppError(422,"SCRIPT_POLICY_SCRIPT_REQUIRED","脚本策略至少需要选择一个已发布脚本。");
    if (nodeNames.some((name) => excludedNodeNames.includes(name))) throw new AppError(422,"SCRIPT_POLICY_TARGET_CONFLICT","同一节点不能同时直接选中和排除。");

    const groups = groupNames.length ? await client.query("SELECT id,name FROM node_groups WHERE cluster_id=$1 AND name=ANY($2::text[])",[clusterId,groupNames]) : { rows:[] };
    const nodes = [...nodeNames,...excludedNodeNames].length ? await client.query("SELECT id,name FROM nodes WHERE cluster_id=$1 AND name=ANY($2::text[])",[clusterId,[...nodeNames,...excludedNodeNames]]) : { rows:[] };
    const groupIds = new Map(groups.rows.map((row) => [text(row.name),text(row.id)]));
    const nodeIds = new Map(nodes.rows.map((row) => [text(row.name),text(row.id)]));
    const missingGroups = groupNames.filter((name) => !groupIds.has(name));
    const missingNodes = [...nodeNames,...excludedNodeNames].filter((name) => !nodeIds.has(name));
    if (missingGroups.length || missingNodes.length) throw new AppError(422,"SCRIPT_POLICY_TARGET_NOT_FOUND","策略包含不存在的节点组或节点。",{ missingGroups,missingNodes });

    if (excludedNodeNames.length) {
      const inherited = await client.query(`SELECT DISTINCT n.name FROM node_group_memberships gm
        JOIN nodes n ON n.id=gm.node_id JOIN node_groups g ON g.id=gm.group_id
        WHERE g.cluster_id=$1 AND g.name=ANY($2::text[]) AND n.name=ANY($3::text[])`,[clusterId,groupNames,excludedNodeNames]);
      const inheritedNames = new Set(inherited.rows.map((row) => text(row.name)));
      const invalidExclusions = excludedNodeNames.filter((name) => !inheritedNames.has(name));
      if (invalidExclusions.length) throw new AppError(422,"SCRIPT_POLICY_EXCLUSION_INVALID","只能排除由已选节点组继承的节点。",{ invalidExclusions });
    }

    const scriptIds = Array.from(new Set(input.scripts.map((item) => item.scriptId)));
    if (scriptIds.length !== input.scripts.length) throw new AppError(422,"SCRIPT_POLICY_SCRIPT_DUPLICATE","同一策略不能重复选择同一个脚本。");
    const versions = await client.query(`SELECT s.id AS script_id,v.id AS version_id FROM scripts s
      JOIN script_versions v ON v.script_id=s.id
      WHERE s.cluster_id=$1 AND s.status='published' AND v.published_at IS NOT NULL
        AND EXISTS (SELECT 1 FROM unnest($2::uuid[],$3::uuid[]) AS wanted(script_id,version_id)
          WHERE wanted.script_id=s.id AND wanted.version_id=v.id)`,[clusterId,input.scripts.map((item) => item.scriptId),input.scripts.map((item) => item.versionId)]);
    if (versions.rows.length !== input.scripts.length) throw new AppError(422,"SCRIPT_POLICY_VERSION_INVALID","策略只能选择属于当前集群的已发布脚本版本。");

    await client.query("DELETE FROM script_policy_targets WHERE policy_id=$1",[policyId]);
    await client.query("DELETE FROM script_policy_scripts WHERE policy_id=$1",[policyId]);
    for (const name of groupNames) await client.query("INSERT INTO script_policy_targets (policy_id,target_type,target_id,mode) VALUES ($1,'group',$2,'include')",[policyId,groupIds.get(name)]);
    for (const name of nodeNames) await client.query("INSERT INTO script_policy_targets (policy_id,target_type,target_id,mode) VALUES ($1,'node',$2,'include')",[policyId,nodeIds.get(name)]);
    for (const name of excludedNodeNames) await client.query("INSERT INTO script_policy_targets (policy_id,target_type,target_id,mode) VALUES ($1,'node',$2,'exclude')",[policyId,nodeIds.get(name)]);
    for (const script of input.scripts) await client.query(`INSERT INTO script_policy_scripts
      (policy_id,script_id,script_version_id,sort_order,parameters,enabled) VALUES ($1,$2,$3,$4,$5::jsonb,true)`,
    [policyId,script.scriptId,script.versionId,Math.max(0,Math.min(9999,script.sortOrder ?? 100)),JSON.stringify(script.params || {})]);
  }

  async function getScript(id: string) {
    const result = await pool.query(`SELECT s.*,
      row_to_json(current_version) AS current_version,
      row_to_json(latest_version) AS latest_version
      FROM scripts s
      LEFT JOIN LATERAL (SELECT * FROM script_versions v WHERE v.script_id=s.id AND v.published_at IS NOT NULL ORDER BY v.version DESC LIMIT 1) current_version ON true
      LEFT JOIN LATERAL (SELECT * FROM script_versions v WHERE v.script_id=s.id ORDER BY v.version DESC LIMIT 1) latest_version ON true
      WHERE s.id=$1`, [id]);
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: text(row.id), slug: text(row.slug), name: text(row.name),
      category: row.stage === "pre" ? "prescript" : "postscript",
      language: text(row.language), stage: text(row.stage), description: text(row.description), status: text(row.status),
      currentVersionId: text((row.current_version as Record<string, unknown> | null)?.id),
      currentVersion: mapVersion(row.current_version as Record<string, unknown> | null),
      latestVersion: mapVersion(row.latest_version as Record<string, unknown> | null),
      createdAt: iso(row.created_at), updatedAt: iso(row.updated_at)
    };
  }

  async function resolveScopeId(client: Queryable, clusterId: string, type: ScriptBindingInput["scopeType"], name: string) {
    const table = type === "group" ? "node_groups" : type === "node" ? "nodes" : "install_templates";
    const result = await client.query(`SELECT id FROM ${table} WHERE cluster_id=$1 AND (id::text=$2 OR name=$2)`, [clusterId, name]);
    const id = text(result.rows[0]?.id);
    if (!id) throw new Error(type === "group" ? "脚本分配的节点组不存在。" : type === "node" ? "脚本分配的节点不存在。" : "脚本分配的安装模板不存在。");
    return id;
  }

  return {
    async listImages() {
      const result = await pool.query(`SELECT i.id,i.name,i.family,i.version,i.architecture,i.source_path,i.profile_name,i.status,i.checksum,i.created_at,i.updated_at,
        count(DISTINCT t.id)::int AS template_count
        FROM os_images i
        LEFT JOIN install_template_versions v ON v.image_id=i.id
        LEFT JOIN install_templates t ON t.id=v.template_id
        GROUP BY i.id ORDER BY i.name`);
      return result.rows.map((row) => ({
        id: text(row.id), name: text(row.name), osFamily: text(row.family), version: text(row.version), arch: text(row.architecture),
        sourcePath: text(row.source_path), profileName: text(row.profile_name), status: text(row.status), checksum: text(row.checksum),
        installerType: installerTypeForFamily(text(row.family)), templateCount: Number(row.template_count || 0),
        createdAt: iso(row.created_at), updatedAt: iso(row.updated_at)
      }));
    },
    async createImage(input: ImageInput) {
      const clusterId = await defaultClusterId(pool);
      const result = await pool.query(`INSERT INTO os_images
        (cluster_id,name,family,version,architecture,distribution_name,profile_name,source_path,checksum,status)
        VALUES ($1,$2,$3,$4,$5,$2,$6,$7,$8,$9) RETURNING id`,
        [clusterId,input.name,input.osFamily,input.version,input.arch,input.profileName,input.sourcePath,input.checksum || "",input.status || "ready"]);
      return (await this.listImages()).find((item) => item.id === text(result.rows[0]?.id));
    },
    async updateImage(id: string, input: ImageUpdateInput) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const selected = await client.query(`SELECT id,name,family,version,architecture,profile_name,source_path
          FROM os_images WHERE id=$1 FOR UPDATE`,[id]);
        const current = selected.rows[0];
        if (!current) { await client.query("ROLLBACK"); return null; }
        if (text(current.profile_name) !== input.profileName || text(current.source_path) !== input.sourcePath) {
          throw new AppError(409,"IMAGE_PROFILE_IMMUTABLE","Confluent Profile 名称和目录由真实部署内容决定，不能在工作台中修改。");
        }
        const references = await client.query(`SELECT count(DISTINCT t.id)::int AS template_count
          FROM install_template_versions v JOIN install_templates t ON t.id=v.template_id
          WHERE v.image_id=$1`,[id]);
        const templateCount = Number(references.rows[0]?.template_count || 0);
        if (templateCount > 0 && (text(current.family) !== input.osFamily || text(current.architecture) !== input.arch)) {
          throw new AppError(409,"IMAGE_COMPATIBILITY_LOCKED","该系统镜像已经绑定安装模板，不能修改系统类型或处理器架构。请先迁移或删除关联模板。",{ templateCount });
        }
        await client.query(`UPDATE os_images SET name=$2,family=$3,version=$4,architecture=$5,
          distribution_name=$2,checksum=$6,updated_at=now() WHERE id=$1`,
        [id,input.name,input.osFamily,input.version,input.arch,input.checksum || ""]);
        await client.query("COMMIT");
        return (await this.listImages()).find((item) => item.id === id) || null;
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    },
    async deleteImage(id: string) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const selected = await client.query("SELECT id,name FROM os_images WHERE id=$1 FOR UPDATE",[id]);
        if (!selected.rows[0]) { await client.query("ROLLBACK"); return false; }
        const references = await client.query(`SELECT count(DISTINCT t.id)::int AS template_count
          FROM install_template_versions v JOIN install_templates t ON t.id=v.template_id
          WHERE v.image_id=$1`,[id]);
        const templateCount = Number(references.rows[0]?.template_count || 0);
        if (templateCount > 0) throw new AppError(409,"IMAGE_IN_USE",`该系统镜像仍被 ${templateCount} 套安装模板引用，不能取消管理。`,{ templateCount });
        await client.query("DELETE FROM os_images WHERE id=$1",[id]);
        await client.query("COMMIT");
        return true;
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    },
    async listTemplates() {
      const result = await pool.query(`SELECT t.id,t.name,t.status,t.current_version,t.created_at,t.updated_at,
        v.id AS template_version_id,v.image_id,v.installer_type,v.timezone,v.partitioning,v.packages,v.services,v.sync_files,
        COALESCE(NULLIF(v.custom_config,''),v.kickstart_custom,'') AS custom_config,
        COALESCE(i.profile_name,'') AS profile_name,COALESCE(i.name,'') AS image_name,COALESCE(i.family,'') AS image_family,
        COALESCE(m.deployment_profile_name,'') AS deployment_profile_name,COALESCE(m.status,'not_generated') AS materialization_status,
        m.materialized_at,COALESCE(m.error_message,'') AS materialization_error,
        (SELECT count(*)::int FROM deployments d JOIN install_template_versions dv ON dv.id=d.template_version_id WHERE dv.template_id=t.id) AS deployment_count,
        (SELECT count(*)::int FROM node_roles r WHERE r.default_template_id=t.id) AS role_count
        FROM install_templates t
        LEFT JOIN install_template_versions v ON v.template_id=t.id AND v.version=t.current_version
        LEFT JOIN os_images i ON i.id=v.image_id
        LEFT JOIN install_template_materializations m ON m.template_version_id=v.id
        ORDER BY t.updated_at DESC`);
      return result.rows.map((row) => ({
        id: text(row.id), name: text(row.name), imageId: text(row.image_id), imageName: text(row.image_name), imageFamily: text(row.image_family),
        profileName: text(row.profile_name), installerType: text(row.installer_type) as InstallerType, timezone: text(row.timezone),
        partitioning: typeof row.partitioning === "string" ? row.partitioning : JSON.stringify(row.partitioning ?? ""),
        packages: list(row.packages), services: list(row.services), syncFiles: list(row.sync_files), customConfig: text(row.custom_config),
        status: text(row.status), version: Number(row.current_version || 1), templateVersionId: text(row.template_version_id),
        deploymentProfileName: text(row.deployment_profile_name), materializationStatus: text(row.materialization_status),
        materializedAt: iso(row.materialized_at), materializationError: text(row.materialization_error),
        deploymentCount: Number(row.deployment_count || 0), roleCount: Number(row.role_count || 0),
        createdAt: iso(row.created_at), updatedAt: iso(row.updated_at)
      }));
    },
    async createTemplate(input: TemplateInput) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const clusterId = await defaultClusterId(client);
        const image = await client.query("SELECT id,family FROM os_images WHERE id=$1 AND cluster_id=$2 FOR SHARE", [input.imageId,clusterId]);
        if (!image.rows[0]) throw new AppError(422,"INSTALL_TEMPLATE_IMAGE_NOT_FOUND","安装模板绑定的系统镜像不存在。");
        if (installerTypeForFamily(text(image.rows[0].family)) !== input.installerType) throw new AppError(422,"INSTALLER_IMAGE_MISMATCH","安装器类型与系统镜像不匹配。");
        const template = await client.query(`INSERT INTO install_templates (cluster_id,name,status)
          VALUES ($1,$2,'draft') RETURNING id`, [clusterId,input.name]);
        const id = text(template.rows[0]?.id);
        await client.query(`INSERT INTO install_template_versions
          (template_id,version,image_id,installer_type,timezone,partitioning,packages,services,sync_files,kickstart_custom,custom_config,validation,published_at)
          VALUES ($1,1,$2::uuid,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb,$9,$9,'{}'::jsonb,NULL)`,
          [id,input.imageId,input.installerType,input.timezone,JSON.stringify(input.partitioning),JSON.stringify(input.packages),JSON.stringify(input.services),JSON.stringify(input.syncFiles),input.customConfig || ""]);
        await bindDefaultBaselines(client,clusterId,id);
        await client.query("COMMIT");
        return (await this.listTemplates()).find((item) => item.id === id);
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    },
    async updateTemplate(id: string, input: Partial<TemplateInput>) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const currentResult = await client.query(`SELECT t.*,v.image_id,v.installer_type,v.timezone,v.partitioning,v.packages,v.services,v.sync_files,
          COALESCE(NULLIF(v.custom_config,''),v.kickstart_custom,'') AS custom_config,i.family
          FROM install_templates t
          JOIN install_template_versions v ON v.template_id=t.id AND v.version=t.current_version
          JOIN os_images i ON i.id=v.image_id
          WHERE t.id=$1 FOR UPDATE OF t`, [id]);
        const current = currentResult.rows[0];
        if (!current) { await client.query("ROLLBACK"); return null; }
        if (input.imageId && input.imageId !== text(current.image_id)) throw new AppError(409,"INSTALL_TEMPLATE_IMAGE_IMMUTABLE","已有安装模板不能更换基础镜像，请复制为新模板。");
        const expectedInstaller = installerTypeForFamily(text(current.family));
        if (input.installerType && input.installerType !== expectedInstaller) throw new AppError(422,"INSTALLER_IMAGE_MISMATCH","安装器类型与系统镜像不匹配。");
        const version = Number(current.current_version) + 1;
        await client.query(`INSERT INTO install_template_versions
          (template_id,version,image_id,installer_type,timezone,partitioning,packages,services,sync_files,kickstart_custom,custom_config,validation,published_at)
          VALUES ($1,$2,$3::uuid,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb,$10,$10,'{}'::jsonb,NULL)`, [
          id,version,text(current.image_id),expectedInstaller,input.timezone ?? text(current.timezone),JSON.stringify(input.partitioning ?? current.partitioning),
          JSON.stringify(input.packages ?? list(current.packages)),JSON.stringify(input.services ?? list(current.services)),JSON.stringify(input.syncFiles ?? list(current.sync_files)),
          input.customConfig ?? text(current.custom_config)
        ]);
        await client.query("UPDATE install_templates SET name=$2,status='draft',current_version=$3,updated_at=now() WHERE id=$1", [id,input.name ?? current.name,version]);
        await client.query("COMMIT");
        return (await this.listTemplates()).find((item) => item.id === id) || null;
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    },
    async cloneTemplate(id: string, name: string) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const sourceResult = await client.query(`SELECT t.id,t.cluster_id,t.description,t.current_version,
          v.image_id,v.installer_type,v.timezone,v.partitioning,v.packages,v.services,v.sync_files,
          v.kickstart_custom,COALESCE(NULLIF(v.custom_config,''),v.kickstart_custom,'') AS custom_config,v.validation
          FROM install_templates t
          JOIN install_template_versions v ON v.template_id=t.id AND v.version=t.current_version
          WHERE t.id=$1 FOR UPDATE OF t`,[id]);
        const source = sourceResult.rows[0];
        if (!source) { await client.query("ROLLBACK"); return null; }

        const duplicate = await client.query("SELECT id FROM install_templates WHERE cluster_id=$1 AND name=$2",[source.cluster_id,name]);
        if (duplicate.rows[0]) throw new AppError(409,"INSTALL_TEMPLATE_NAME_EXISTS","模板名称已经存在，请换一个名称。");

        const inserted = await client.query(`INSERT INTO install_templates
          (cluster_id,name,description,status,current_version)
          VALUES ($1,$2,$3,'draft',1) RETURNING id`,[source.cluster_id,name,text(source.description)]);
        const cloneId = text(inserted.rows[0]?.id);
        await client.query(`INSERT INTO install_template_versions
          (template_id,version,image_id,installer_type,timezone,partitioning,packages,services,sync_files,kickstart_custom,custom_config,validation,published_at)
          VALUES ($1,1,$2::uuid,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb,$9,$10,$11::jsonb,NULL)`,[
          cloneId,text(source.image_id),text(source.installer_type),text(source.timezone),JSON.stringify(source.partitioning ?? ""),
          JSON.stringify(list(source.packages)),JSON.stringify(list(source.services)),JSON.stringify(list(source.sync_files)),
          text(source.kickstart_custom),text(source.custom_config),JSON.stringify(source.validation ?? {})
        ]);
        await client.query(`INSERT INTO script_bindings
          (script_version_id,scope_type,scope_id,mode,sort_order,parameters,enabled)
          SELECT script_version_id,'template',$2::uuid,mode,sort_order,parameters,enabled
          FROM script_bindings WHERE scope_type='template' AND scope_id=$1::uuid
          ON CONFLICT (script_version_id,scope_type,scope_id) DO NOTHING`,[id,cloneId]);
        await client.query("COMMIT");
        return (await this.listTemplates()).find((item) => item.id === cloneId) || null;
      } catch (error) {
        await client.query("ROLLBACK");
        if ((error as { code?: string }).code === "23505") {
          throw new AppError(409,"INSTALL_TEMPLATE_NAME_EXISTS","模板名称已经存在，请换一个名称。");
        }
        throw error;
      } finally { client.release(); }
    },
    async deleteTemplate(id: string) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const selected = await client.query("SELECT id,name FROM install_templates WHERE id=$1 FOR UPDATE",[id]);
        if (!selected.rows[0]) { await client.query("ROLLBACK"); return false; }
        const deployments = await client.query(`SELECT count(*)::int AS deployment_count FROM deployments d
          JOIN install_template_versions v ON v.id=d.template_version_id WHERE v.template_id=$1`,[id]);
        const roles = await client.query("SELECT count(*)::int AS role_count FROM node_roles WHERE default_template_id=$1",[id]);
        const deploymentCount = Number(deployments.rows[0]?.deployment_count || 0);
        const roleCount = Number(roles.rows[0]?.role_count || 0);
        if (deploymentCount > 0 || roleCount > 0) {
          throw new AppError(409,"INSTALL_TEMPLATE_IN_USE",`该安装模板仍被 ${deploymentCount} 个部署任务和 ${roleCount} 个节点角色引用，不能删除。`,{ deploymentCount,roleCount });
        }
        await client.query("DELETE FROM script_bindings WHERE scope_type='template' AND scope_id=$1::uuid",[id]);
        await client.query("DELETE FROM install_templates WHERE id=$1",[id]);
        await client.query("COMMIT");
        return true;
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    },
    async recordMaterialization(id: string, input: { deploymentProfileName: string; installerType: InstallerType; status: "ready" | "failed"; manifest: Record<string,unknown>; backupPath?: string; errorMessage?: string }) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const current = await client.query(`SELECT v.id AS version_id,v.installer_type
          FROM install_templates t JOIN install_template_versions v ON v.template_id=t.id AND v.version=t.current_version
          WHERE t.id=$1 FOR UPDATE OF t`, [id]);
        const versionId = text(current.rows[0]?.version_id);
        if (!versionId) { await client.query("ROLLBACK"); return null; }
        if (text(current.rows[0]?.installer_type) !== input.installerType) throw new AppError(409,"INSTALL_TEMPLATE_VERSION_CHANGED","模板版本的安装器类型已经变化，请重新预检。");
        await client.query(`INSERT INTO install_template_materializations
          (template_version_id,source_profile_name,deployment_profile_name,installer_type,status,manifest,backup_path,error_message,materialized_at)
          SELECT $1::uuid,i.profile_name,$2,$3,$4,$5::jsonb,$6,$7,CASE WHEN $4='ready' THEN now() ELSE NULL END
          FROM install_template_versions v JOIN os_images i ON i.id=v.image_id WHERE v.id=$1::uuid
          ON CONFLICT (template_version_id) DO UPDATE SET
            deployment_profile_name=EXCLUDED.deployment_profile_name,status=EXCLUDED.status,manifest=EXCLUDED.manifest,
            backup_path=EXCLUDED.backup_path,error_message=EXCLUDED.error_message,materialized_at=EXCLUDED.materialized_at,updated_at=now()`,
          [versionId,input.deploymentProfileName,input.installerType,input.status,JSON.stringify(input.manifest),input.backupPath || "",(input.errorMessage || "").slice(0,2000)]);
        await client.query("UPDATE install_templates SET status=$2,updated_at=now() WHERE id=$1", [id,input.status === "ready" ? "published" : "draft"]);
        await client.query("UPDATE install_template_versions SET published_at=CASE WHEN $2='ready' THEN now() ELSE NULL END WHERE id=$1", [versionId,input.status]);
        await client.query("COMMIT");
        return (await this.listTemplates()).find((item) => item.id === id) || null;
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    },
    async seedBuiltinBaselines() {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const clusterId = await defaultClusterId(client);
        await ensureDefaultScriptPolicy(client,clusterId);
        const seeded = await client.query("SELECT 1 FROM platform_seed_runs WHERE seed_key=$1 AND cluster_id=$2", [BUILTIN_BASELINE_SEED,clusterId]);
        if (seeded.rows.length) {
          await bindDefaultBaselines(client,clusterId,"");
          await client.query("COMMIT");
          return { applied: false, scripts: 0, bindings: 0 };
        }

        let scriptCount = 0;
        for (const baseline of BUILTIN_BASELINES) {
          const inserted = await client.query(`INSERT INTO scripts
            (cluster_id,slug,name,stage,language,description,status)
            VALUES ($1,$2,$3,$4,'bash',$5,'published')
            ON CONFLICT (cluster_id,slug) DO NOTHING RETURNING id`,
          [clusterId,baseline.slug,baseline.name,baseline.stage,baseline.description]);
          let scriptId = text(inserted.rows[0]?.id);
          if (!scriptId) {
            const existing = await client.query("SELECT id FROM scripts WHERE cluster_id=$1 AND slug=$2", [clusterId,baseline.slug]);
            scriptId = text(existing.rows[0]?.id);
          } else {
            scriptCount += 1;
          }
          if (!scriptId) throw new Error(`无法初始化内置脚本：${baseline.slug}`);

          const version = await client.query("SELECT id,version,checksum,validation FROM script_versions WHERE script_id=$1 ORDER BY version DESC LIMIT 1", [scriptId]);
          const checksum = createHash("sha256").update(baseline.content).digest("hex");
          if (!version.rows.length) {
            await client.query(`INSERT INTO script_versions
              (script_id,version,content,checksum,timeout_seconds,risk_level,validation,published_at)
              VALUES ($1,1,$2,$3,1800,$4,$5::jsonb,now())`, [
              scriptId,
              baseline.content,
              checksum,
              baseline.riskLevel,
              JSON.stringify({ builtin: true, seed: BUILTIN_BASELINE_SEED })
            ]);
            await client.query("UPDATE scripts SET status='published',updated_at=now() WHERE id=$1", [scriptId]);
          } else if (text(version.rows[0]?.checksum) !== checksum && (version.rows[0]?.validation as Record<string,unknown> | null)?.builtin === true) {
            await client.query(`INSERT INTO script_versions
              (script_id,version,content,checksum,timeout_seconds,risk_level,validation,published_at)
              VALUES ($1,$2,$3,$4,1800,$5,$6::jsonb,now())`, [
              scriptId,
              Number(version.rows[0]?.version || 0) + 1,
              baseline.content,
              checksum,
              baseline.riskLevel,
              JSON.stringify({ builtin: true, seed: BUILTIN_BASELINE_SEED })
            ]);
            await client.query("UPDATE scripts SET name=$2,stage=$3,description=$4,status='published',updated_at=now() WHERE id=$1", [scriptId,baseline.name,baseline.stage,baseline.description]);
          }
        }

        const before = await client.query(`SELECT count(*)::int AS count FROM script_policy_scripts ps
          JOIN script_policies p ON p.id=ps.policy_id JOIN scripts s ON s.id=ps.script_id
          WHERE p.cluster_id=$1 AND p.is_default=true AND s.slug=ANY($2::text[])`, [clusterId,BUILTIN_BASELINES.filter((item) => item.defaultForTemplates).map((item) => item.slug)]);
        await bindDefaultBaselines(client,clusterId,"");
        const after = await client.query(`SELECT count(*)::int AS count FROM script_policy_scripts ps
          JOIN script_policies p ON p.id=ps.policy_id JOIN scripts s ON s.id=ps.script_id
          WHERE p.cluster_id=$1 AND p.is_default=true AND s.slug=ANY($2::text[])`, [clusterId,BUILTIN_BASELINES.filter((item) => item.defaultForTemplates).map((item) => item.slug)]);
        const bindingCount = Number(after.rows[0]?.count || 0) - Number(before.rows[0]?.count || 0);
        await client.query("INSERT INTO platform_seed_runs (seed_key,cluster_id) VALUES ($1,$2)", [BUILTIN_BASELINE_SEED,clusterId]);
        await client.query("COMMIT");
        return { applied: true, scripts: scriptCount, bindings: bindingCount };
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    },
    async getMaterialization(id: string) {
      const templates = await this.listTemplates();
      const template = templates.find((item) => item.id === id);
      if (!template) return null;
      const cluster = await pool.query("SELECT cluster_id FROM install_templates WHERE id=$1",[id]);
      const clusterId = text(cluster.rows[0]?.cluster_id);
      if (!clusterId) return null;
      const nodes = await policyNodes(clusterId);
      const policies = await loadPolicyRules(clusterId);
      return {
        template,
        targetNodes:nodes.map((node) => node.name),
        scripts:resolvePolicyScripts(nodes,policies)
      };
    },
    async listScripts() {
      const rows = await pool.query("SELECT id FROM scripts ORDER BY stage,name");
      return Promise.all(rows.rows.map((row) => getScript(text(row.id))));
    },
    getScript,
    async createScript(input: ScriptInput) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const clusterId = await defaultClusterId(client);
        const script = await client.query(`INSERT INTO scripts (cluster_id,slug,name,stage,language,description,status)
          VALUES ($1,$2,$3,$4,$5,$6,'draft') RETURNING id`, [clusterId,input.slug,input.name,input.stage,input.language,input.description || ""]);
        const id = text(script.rows[0]?.id);
        await client.query(`INSERT INTO script_versions
          (script_id,version,content,checksum,timeout_seconds,risk_level,validation)
          VALUES ($1,1,$2,$3,$4,$5,$6::jsonb)`, [id,input.content,input.checksum,input.timeoutSeconds || 900,input.riskLevel || "medium",JSON.stringify(input.validation || {})]);
        await client.query("COMMIT");
        return getScript(id);
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    },
    async updateScript(id: string, input: Partial<Omit<ScriptInput,"content" | "checksum">>) {
      const result = await pool.query(`UPDATE scripts SET slug=COALESCE($2,slug),name=COALESCE($3,name),stage=COALESCE($4,stage),
        description=COALESCE($5,description),updated_at=now() WHERE id=$1 RETURNING id`, [id,input.slug ?? null,input.name ?? null,input.stage ?? null,input.description ?? null]);
      return result.rows.length ? getScript(id) : null;
    },
    async deleteScript(id: string) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const selected = await client.query("SELECT id,name FROM scripts WHERE id=$1 FOR UPDATE",[id]);
        if (!selected.rows[0]) { await client.query("ROLLBACK"); return false; }
        const references = await client.query(`SELECT p.id,p.name FROM script_policy_scripts ps
          JOIN script_policies p ON p.id=ps.policy_id WHERE ps.script_id=$1 ORDER BY p.name`,[id]);
        if (references.rows.length) {
          throw new AppError(409,"SCRIPT_IN_USE_BY_POLICY","该脚本仍被脚本应用策略引用，请先从相关策略中移除。",{
            policies:references.rows.map((row) => ({ id:text(row.id),name:text(row.name) }))
          });
        }
        await client.query("DELETE FROM scripts WHERE id=$1",[id]);
        await client.query("COMMIT");
        return true;
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    },
    async listScriptVersions(scriptId: string) {
      const result = await pool.query("SELECT * FROM script_versions WHERE script_id=$1 ORDER BY version DESC", [scriptId]);
      return result.rows.map(mapVersion).filter(Boolean);
    },
    async createScriptVersion(scriptId: string, input: Pick<ScriptInput,"content" | "checksum" | "timeoutSeconds" | "riskLevel" | "validation">) {
      const result = await pool.query(`INSERT INTO script_versions
        (script_id,version,content,checksum,timeout_seconds,risk_level,validation)
        SELECT $1,COALESCE(max(version),0)+1,$2,$3,$4,$5,$6::jsonb FROM script_versions WHERE script_id=$1 RETURNING *`,
        [scriptId,input.content,input.checksum,input.timeoutSeconds || 900,input.riskLevel || "medium",JSON.stringify(input.validation || {})]);
      return mapVersion(result.rows[0]);
    },
    async publishScriptVersion(scriptId: string, versionId: string) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const version = await client.query("UPDATE script_versions SET published_at=COALESCE(published_at,now()) WHERE id=$1 AND script_id=$2 RETURNING id", [versionId,scriptId]);
        if (!version.rows[0]) { await client.query("ROLLBACK"); return null; }
        await client.query("UPDATE scripts SET status='published',updated_at=now() WHERE id=$1", [scriptId]);
        await client.query("COMMIT");
        return getScript(scriptId);
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    },
    async listScriptPolicies() {
      const clusterId = await defaultClusterId(pool);
      const [nodes,policies] = await Promise.all([policyNodes(clusterId),loadPolicyRules(clusterId)]);
      return policies.map((policy) => ({
        id:policy.id,name:policy.name,description:text((policy as unknown as Record<string,unknown>).description),scopeType:policy.scopeType,priority:policy.priority,
        enabled:policy.enabled,isDefault:policy.isDefault,syncStatus:text((policy as unknown as Record<string,unknown>).syncStatus),
        lastAppliedAt:text((policy as unknown as Record<string,unknown>).lastAppliedAt),lastError:text((policy as unknown as Record<string,unknown>).lastError),
        groupNames:policy.groupNames,nodeNames:policy.nodeNames,excludedNodeNames:policy.excludedNodeNames,
        effectiveNodeNames:effectivePolicyNodes(policy,nodes),
        scripts:policy.scripts.map((script) => ({
          scriptId:script.scriptId,scriptName:text((script as unknown as Record<string,unknown>).scriptName),versionId:script.versionId,
          version:Number((script as unknown as Record<string,unknown>).version || 0),sortOrder:script.sortOrder,params:(script as unknown as Record<string,unknown>).params || {}
        }))
      }));
    },
    async createScriptPolicy(input: ScriptPolicyInput) {
      if (input.scopeType === "global") throw new AppError(409,"SCRIPT_POLICY_GLOBAL_EXISTS","每个集群只能有一个全局默认策略，请直接编辑现有默认策略。");
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const clusterId = await defaultClusterId(client);
        const inserted = await client.query(`INSERT INTO script_policies
          (cluster_id,name,description,scope_type,priority,enabled,is_default,sync_status)
          VALUES ($1,$2,$3,$4,$5,$6,false,'pending') RETURNING id`,[
          clusterId,input.name.trim(),input.description?.trim() || "",input.scopeType,Math.max(0,Math.min(9999,input.priority ?? 100)),input.enabled !== false
        ]);
        const id = text(inserted.rows[0]?.id);
        await savePolicyTargetsAndScripts(client,clusterId,id,input);
        await markMaterializationsStale(client);
        await client.query("COMMIT");
        return (await this.listScriptPolicies()).find((policy) => policy.id === id) || null;
      } catch (error) {
        await client.query("ROLLBACK");
        if ((error as { code?: string }).code === "23505") throw new AppError(409,"SCRIPT_POLICY_NAME_EXISTS","脚本策略名称已经存在，请换一个名称。");
        throw error;
      } finally { client.release(); }
    },
    async updateScriptPolicy(id: string,input: ScriptPolicyInput) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const current = await client.query("SELECT cluster_id,is_default FROM script_policies WHERE id=$1 FOR UPDATE",[id]);
        if (!current.rows[0]) { await client.query("ROLLBACK"); return null; }
        const clusterId = text(current.rows[0].cluster_id);
        const isDefault = Boolean(current.rows[0].is_default);
        if (isDefault && input.scopeType !== "global") throw new AppError(409,"SCRIPT_POLICY_DEFAULT_SCOPE_LOCKED","全局默认策略不能改为节点组或节点策略。");
        if (!isDefault && input.scopeType === "global") throw new AppError(409,"SCRIPT_POLICY_GLOBAL_EXISTS","每个集群只能有一个全局默认策略。");
        await client.query(`UPDATE script_policies SET name=$2,description=$3,scope_type=$4,priority=$5,enabled=$6,
          sync_status='pending',last_error='',updated_at=now() WHERE id=$1`,[
          id,input.name.trim(),input.description?.trim() || "",input.scopeType,Math.max(0,Math.min(9999,input.priority ?? 100)),input.enabled !== false
        ]);
        await savePolicyTargetsAndScripts(client,clusterId,id,input);
        await markMaterializationsStale(client);
        await client.query("COMMIT");
        return (await this.listScriptPolicies()).find((policy) => policy.id === id) || null;
      } catch (error) {
        await client.query("ROLLBACK");
        if ((error as { code?: string }).code === "23505") throw new AppError(409,"SCRIPT_POLICY_NAME_EXISTS","脚本策略名称已经存在，请换一个名称。");
        throw error;
      } finally { client.release(); }
    },
    async deleteScriptPolicy(id: string) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const selected = await client.query("SELECT is_default FROM script_policies WHERE id=$1 FOR UPDATE",[id]);
        if (!selected.rows[0]) { await client.query("ROLLBACK"); return false; }
        if (selected.rows[0].is_default) throw new AppError(409,"SCRIPT_POLICY_DEFAULT_DELETE_FORBIDDEN","全局默认策略不能删除，只能编辑其中的脚本。");
        await client.query("DELETE FROM script_policies WHERE id=$1",[id]);
        await markMaterializationsStale(client);
        await client.query("COMMIT");
        return true;
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    },
    async listStaleTemplateIds() {
      const result = await pool.query(`SELECT t.id FROM install_templates t
        JOIN install_template_versions v ON v.template_id=t.id AND v.version=t.current_version
        JOIN install_template_materializations m ON m.template_version_id=v.id
        WHERE t.status='published' AND m.status='stale' ORDER BY t.updated_at`);
      return result.rows.map((row) => text(row.id));
    },
    async findTemplateByDeploymentProfile(profileName: string) {
      const result = await pool.query(`SELECT t.id,m.status FROM install_templates t
        JOIN install_template_versions v ON v.template_id=t.id AND v.version=t.current_version
        JOIN install_template_materializations m ON m.template_version_id=v.id
        WHERE m.deployment_profile_name=$1 LIMIT 1`,[profileName]);
      return result.rows[0] ? { id:text(result.rows[0].id),status:text(result.rows[0].status) } : null;
    },
    async markScriptPolicySync(status: "pending" | "synced" | "failed",errorMessage = "") {
      await pool.query(`UPDATE script_policies SET sync_status=$1,last_error=$2,
        last_applied_at=CASE WHEN $1='synced' THEN now() ELSE last_applied_at END,updated_at=now()
        WHERE enabled=true`,[status,errorMessage.slice(0,2000)]);
    },
    async listBindings() {
      const result = await pool.query(`SELECT b.*,v.script_id,s.slug,
        CASE b.scope_type WHEN 'group' THEN g.name WHEN 'node' THEN n.name WHEN 'template' THEN t.name ELSE b.scope_id::text END AS scope_name
        FROM script_bindings b JOIN script_versions v ON v.id=b.script_version_id JOIN scripts s ON s.id=v.script_id
        LEFT JOIN node_groups g ON b.scope_type='group' AND g.id=b.scope_id
        LEFT JOIN nodes n ON b.scope_type='node' AND n.id=b.scope_id
        LEFT JOIN install_templates t ON b.scope_type='template' AND t.id=b.scope_id
        ORDER BY b.scope_type,scope_name,b.sort_order`);
      return result.rows.map((row) => ({
        id: text(row.id), scopeType: text(row.scope_type), scopeName: text(row.scope_name), scriptId: text(row.script_id || ""),
        versionId: text(row.script_version_id), mode: text(row.mode), enabled: Boolean(row.enabled), sortOrder: Number(row.sort_order), params: row.parameters || {}
      }));
    },
    async createBinding(input: ScriptBindingInput) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const clusterId = await defaultClusterId(client);
        const scopeId = await resolveScopeId(client,clusterId,input.scopeType,input.scopeName);
        const version = await client.query("SELECT id FROM script_versions WHERE id=$1 AND script_id=$2", [input.versionId,input.scriptId]);
        if (!version.rows[0]) throw new Error("脚本版本不存在。");
        const result = await client.query(`INSERT INTO script_bindings
          (script_version_id,scope_type,scope_id,mode,enabled,sort_order,parameters)
          VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb) RETURNING id`, [input.versionId,input.scopeType,scopeId,input.mode || "include",input.enabled !== false,input.sortOrder || 100,JSON.stringify(input.params || {})]);
        await client.query("COMMIT");
        return (await this.listBindings()).find((item) => item.id === text(result.rows[0]?.id));
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    },
    async updateBinding(id: string, input: Partial<ScriptBindingInput>) {
      const result = await pool.query(`UPDATE script_bindings SET sort_order=COALESCE($2,sort_order),mode=COALESCE($3,mode),enabled=COALESCE($4,enabled),updated_at=now() WHERE id=$1 RETURNING id`,
        [id,input.sortOrder ?? null,input.mode ?? null,input.enabled ?? null]);
      return result.rows.length ? (await this.listBindings()).find((item) => item.id === id) || null : null;
    },
    async deleteBinding(id: string) {
      const result = await pool.query("DELETE FROM script_bindings WHERE id=$1 RETURNING id", [id]);
      return result.rows.length > 0;
    },
    async findActiveIsoImportJob(isoPath = "") {
      const result = await pool.query(`SELECT id,status,progress,message,config
        FROM jobs
        WHERE type='iso_import' AND status IN ('queued','running')
          AND ($1='' OR config->>'isoPath'=$1)
        ORDER BY created_at DESC LIMIT 1`,[isoPath]);
      const row = result.rows[0];
      if (!row) return null;
      const config = (row.config || {}) as Record<string,unknown>;
      return { id:text(row.id),isoPath:text(config.isoPath),customName:text(config.customName),status:text(row.status),progress:Number(row.progress || 0),message:text(row.message) };
    },
    async createIsoImportJob(input: { isoPath: string; customName: string; createdBy: string }) {
      const clusterId = await defaultClusterId(pool);
      const result = await pool.query(`INSERT INTO jobs
        (cluster_id,type,name,target_expression,status,progress,risk_level,config,message,created_by,started_at)
        VALUES ($1,'iso_import','导入 ISO 并生成 Profile',$2,'queued',0,'high',$3::jsonb,'等待 ISO 预检。',$4,now())
        RETURNING id,status,progress,message,config`,[
        clusterId,input.isoPath,JSON.stringify({ isoPath:input.isoPath,customName:input.customName,profiles:[] }),input.createdBy
      ]);
      const row = result.rows[0];
      const config = (row.config || {}) as Record<string,unknown>;
      return { id:text(row.id),isoPath:text(config.isoPath),customName:text(config.customName),status:text(row.status),progress:Number(row.progress || 0),message:text(row.message) };
    },
    async getIsoImportJob(id: string) {
      const result = await pool.query(`SELECT id,status,progress,message,config FROM jobs WHERE id=$1 AND type='iso_import'`,[id]);
      const row = result.rows[0];
      if (!row) return null;
      const config = (row.config || {}) as Record<string,unknown>;
      return { id:text(row.id),isoPath:text(config.isoPath),customName:text(config.customName),status:text(row.status),progress:Number(row.progress || 0),message:text(row.message) };
    },
    async updateIsoImportJob(id: string,input: { status: "queued" | "running" | "completed" | "failed"; progress: number; message: string; profiles?: string[] }) {
      const progress = Math.min(100,Math.max(0,Math.round(input.progress)));
      await pool.query(`UPDATE jobs SET status=$2,progress=$3,message=$4,
        config=config || $5::jsonb,
        started_at=COALESCE(started_at,CASE WHEN $2='running' THEN now() ELSE started_at END),
        finished_at=CASE WHEN $2 IN ('completed','failed') THEN COALESCE(finished_at,now()) ELSE NULL END,
        updated_at=now()
        WHERE id=$1 AND type='iso_import'`,[id,input.status,progress,input.message,JSON.stringify({ profiles:input.profiles || [] })]);
    },
    async listJobs(limit = 100) {
      const result = await pool.query(`SELECT j.*,COALESCE(jsonb_agg(jsonb_build_object(
          'node',n.name,'state',t.status,'stage',t.stage,'progress',t.progress,'message',t.message,'lastObservedAt',t.last_observed_at
        ) ORDER BY n.name) FILTER (WHERE n.id IS NOT NULL),'[]'::jsonb) AS nodes
        FROM jobs j LEFT JOIN job_targets t ON t.job_id=j.id LEFT JOIN nodes n ON n.id=t.node_id
        GROUP BY j.id ORDER BY j.created_at DESC LIMIT $1`, [Math.min(Math.max(limit,1),200)]);
      return result.rows.map((row) => ({
        id: text(row.id), type: text(row.type), name: text(row.name), target: { expression: text(row.target_expression), nodes: list((row.config as Record<string,unknown> | null)?.nodes) },
        status: text(row.status), progress: Number(row.progress), message: text(row.message), createdAt: iso(row.created_at), nodes: row.nodes || []
      }));
    }
  };
}

export type CatalogRepository = ReturnType<typeof createCatalogRepository>;

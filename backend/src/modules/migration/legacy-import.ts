import type { Queryable } from "../../db/pool.js";
import { readLegacySnapshot } from "./legacy-preview.js";
import { createHash } from "node:crypto";

type TransactionClient = Queryable & { release: () => void };
type TransactionPool = Queryable & { connect: () => Promise<TransactionClient> };
type Row = Record<string,unknown>;

function text(value:unknown) { return String(value ?? "").trim(); }
function json(value:unknown,fallback:unknown) { try { return JSON.parse(text(value) || JSON.stringify(fallback)); } catch { return fallback; } }
function stage(value:unknown):"pre" | "post" | "firstboot" { const result=text(value); return result === "pre" || result === "post" ? result : "firstboot"; }
function status(value:unknown,allowed:string[],fallback:string) { const result=text(value); return allowed.includes(result) ? result : fallback; }

export function createLegacyImportService(input:{ databasePath:string;pool:TransactionPool }) {
  return {
    async import(actor = "system") {
      const { snapshot,source } = await readLegacySnapshot(input.databasePath);
      const sourceFingerprint=createHash("sha256").update(JSON.stringify(source)).digest("hex");
      const previous=await input.pool.query("SELECT status,counts FROM legacy_migration_runs WHERE source_fingerprint=$1",[sourceFingerprint]);
      if (previous.rows[0]?.status === "completed") return { source,counts:previous.rows[0].counts,alreadyImported:true };
      const client = await input.pool.connect();
      const counts = { images:0,templates:0,scripts:0,scriptVersions:0,bindings:0,workflows:0,skippedBindings:0 };
      try {
        await client.query("BEGIN");
        await client.query(`INSERT INTO legacy_migration_runs
          (source_fingerprint,source_metadata,status,counts,error_message,executed_by)
          VALUES ($1,$2::jsonb,'running','{}'::jsonb,'',$3)
          ON CONFLICT (source_fingerprint) DO UPDATE SET status='running',counts='{}'::jsonb,error_message='',executed_by=EXCLUDED.executed_by,started_at=now(),finished_at=NULL`,
          [sourceFingerprint,JSON.stringify(source),actor]);
        const clusterResult = await client.query("SELECT id FROM clusters WHERE name='default-cluster'");
        const clusterId = text(clusterResult.rows[0]?.id);
        if (!clusterId) throw new Error("未找到默认集群");

        const imageMap = new Map<string,string>();
        for (const row of snapshot.osImages) {
          const result = await client.query(`INSERT INTO os_images
            (cluster_id,name,family,version,architecture,distribution_name,profile_name,source_path,checksum,status)
            VALUES ($1,$2,$3,$4,$5,$2,$6,$7,$8,$9)
            ON CONFLICT (cluster_id,profile_name) DO UPDATE SET
              name=CASE WHEN os_images.name='' THEN EXCLUDED.name ELSE os_images.name END,
              source_path=CASE WHEN os_images.source_path='' THEN EXCLUDED.source_path ELSE os_images.source_path END,
              updated_at=now() RETURNING id`,[
            clusterId,text(row.name),text(row.os_family),text(row.version),text(row.arch),text(row.profile_name),text(row.source_path),text(row.checksum),status(row.status,["draft","importing","ready","invalid","disabled"],"ready")
          ]);
          imageMap.set(text(row.id),text(result.rows[0]?.id)); counts.images += 1;
        }

        const templateMap = new Map<string,string>();
        for (const row of snapshot.installTemplates) {
          const template = await client.query(`INSERT INTO install_templates (cluster_id,name,status,current_version)
            VALUES ($1,$2,$3,$4) ON CONFLICT (cluster_id,name) DO UPDATE SET updated_at=now() RETURNING id,current_version`,[
            clusterId,text(row.name),status(row.status,["draft","published","disabled"],"draft"),Math.max(Number(row.version || 1),1)
          ]);
          const id=text(template.rows[0]?.id); const version=Math.max(Number(row.version || 1),1); templateMap.set(text(row.id),id);
          await client.query(`INSERT INTO install_template_versions
            (template_id,version,image_id,timezone,partitioning,packages,services,sync_files,kickstart_custom,validation,published_at)
            VALUES ($1,$2,NULLIF($3,'')::uuid,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8::jsonb,$9,'{}'::jsonb,$10)
            ON CONFLICT (template_id,version) DO NOTHING`,[
            id,version,imageMap.get(text(row.image_id)) || "",text(row.timezone) || "Asia/Shanghai",JSON.stringify(text(row.partitioning)),
            JSON.stringify(json(row.packages_json,[])),JSON.stringify(json(row.services_json,[])),JSON.stringify(json(row.syncfiles_json,[])),text(row.kickstart_custom),text(row.status) === "published" ? new Date() : null
          ]);
          await client.query("UPDATE install_templates SET current_version=GREATEST(current_version,$2) WHERE id=$1",[id,version]); counts.templates += 1;
        }

        const scriptMap = new Map<string,string>();
        for (const row of snapshot.scripts) {
          const result = await client.query(`INSERT INTO scripts (cluster_id,slug,name,stage,language,description,status)
            VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (cluster_id,slug) DO UPDATE SET updated_at=now() RETURNING id`,[
            clusterId,text(row.slug),text(row.name),stage(row.stage),text(row.language) === "python" ? "python" : "bash",text(row.description),status(row.status,["draft","published","disabled"],"draft")
          ]);
          scriptMap.set(text(row.id),text(result.rows[0]?.id)); counts.scripts += 1;
        }
        const versionMap = new Map<string,string>();
        const currentVersionByScript = new Map(snapshot.scripts.map((row) => [text(row.id),text(row.current_version_id)]));
        for (const row of snapshot.scriptVersions) {
          const scriptId=scriptMap.get(text(row.script_id)); if (!scriptId) continue;
          const published = currentVersionByScript.get(text(row.script_id)) === text(row.id) ? new Date() : null;
          const result = await client.query(`INSERT INTO script_versions
            (script_id,version,content,checksum,compatibility,parameters,dependencies,timeout_seconds,risk_level,validation,published_at)
            VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8,$9,$10::jsonb,$11)
            ON CONFLICT (script_id,version) DO UPDATE SET published_at=COALESCE(script_versions.published_at,EXCLUDED.published_at) RETURNING id`,[
            scriptId,Number(row.version || 1),text(row.content),text(row.checksum),JSON.stringify(json(row.compatibility_json,{})),JSON.stringify(json(row.params_schema_json,{})),
            JSON.stringify(json(row.dependencies_json,[])),Number(row.timeout_seconds || 900),status(row.risk_level,["low","medium","high"],"medium"),JSON.stringify(json(row.validation_json,{})),published
          ]);
          versionMap.set(text(row.id),text(result.rows[0]?.id)); counts.scriptVersions += 1;
        }

        for (const row of snapshot.scriptAssignments) {
          const versionId=versionMap.get(text(row.version_id)); const scopeType=text(row.scope_type);
          if (!versionId || !["node","group","template"].includes(scopeType)) { counts.skippedBindings += 1; continue; }
          const scopeTable=scopeType === "node" ? "nodes" : scopeType === "group" ? "node_groups" : "install_templates";
          const scopeLegacy=text(row.scope_name);
          const mappedTemplate=scopeType === "template" ? templateMap.get(scopeLegacy) : "";
          const scope=await client.query(`SELECT id FROM ${scopeTable} WHERE cluster_id=$1 AND (id::text=$2 OR name=$2)`,[clusterId,mappedTemplate || scopeLegacy]);
          const scopeId=text(scope.rows[0]?.id); if (!scopeId) { counts.skippedBindings += 1; continue; }
          await client.query(`INSERT INTO script_bindings
            (script_version_id,scope_type,scope_id,mode,sort_order,parameters,enabled)
            VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)
            ON CONFLICT (script_version_id,scope_type,scope_id) DO UPDATE SET sort_order=EXCLUDED.sort_order,enabled=EXCLUDED.enabled,updated_at=now()`,[
            versionId,scopeType,scopeId,text(row.mode) === "exclude" ? "exclude" : "include",Number(row.sort_order || 100),JSON.stringify(json(row.params_json,{})),String(row.enabled) !== "0"
          ]); counts.bindings += 1;
        }

        for (const row of snapshot.workflows) {
          const type=status(row.type,["new_cluster","add_nodes","reinstall_upgrade"],"add_nodes");
          const existing=await client.query("SELECT id FROM deployments WHERE cluster_id=$1 AND name=$2 AND type=$3",[clusterId,text(row.name),type]);
          if (!existing.rows[0]) {
            await client.query(`INSERT INTO deployments (cluster_id,name,type,status,current_stage,created_by)
              VALUES ($1,$2,$3,$4,$5,'legacy-import')`,[clusterId,text(row.name),type,status(row.status,["draft","validating","queued","running","paused","completed","failed","cancelled"],"draft"),Math.min(Math.max(Number(row.current_stage || 1),1),6)]);
            counts.workflows += 1;
          }
        }
        await client.query(`UPDATE legacy_migration_runs SET status='completed',counts=$2::jsonb,finished_at=now()
          WHERE source_fingerprint=$1`,[sourceFingerprint,JSON.stringify(counts)]);
        await client.query("COMMIT");
        return { source,counts,alreadyImported:false };
      } catch (error) {
        await client.query("ROLLBACK");
        await input.pool.query(`INSERT INTO legacy_migration_runs
          (source_fingerprint,source_metadata,status,counts,error_message,executed_by,finished_at)
          VALUES ($1,$2::jsonb,'failed',$3::jsonb,$4,$5,now())
          ON CONFLICT (source_fingerprint) DO UPDATE SET status='failed',counts=EXCLUDED.counts,error_message=EXCLUDED.error_message,executed_by=EXCLUDED.executed_by,finished_at=now()`,
          [sourceFingerprint,JSON.stringify(source),JSON.stringify(counts),error instanceof Error ? error.message.slice(0,2000) : "旧版数据迁移失败",actor]);
        throw error;
      }
      finally { client.release(); }
    }
  };
}

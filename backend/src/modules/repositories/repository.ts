import type { Queryable } from "../../db/pool.js";

export type SoftwareRepositoryInput = {
  name: string;
  type: "yum" | "apt" | "pip" | "conda";
  upstreamUrl: string;
  localPath: string;
  publishUrl: string;
  syncSchedule: string;
};

function map(row: Record<string, unknown>) {
  return {
    id: String(row.id), name: String(row.name), type: String(row.type), upstreamUrl: String(row.upstream_url || ""),
    localPath: String(row.local_path), publishUrl: String(row.publish_url || ""), syncSchedule: String(row.sync_schedule || ""),
    enabled: Boolean(row.enabled), status: String(row.status), lastSyncedAt: row.last_synced_at ? new Date(String(row.last_synced_at)).toISOString() : "",
    updatedAt: row.updated_at ? new Date(String(row.updated_at)).toISOString() : "", origin: "managed" as const, readOnly: false
  };
}

export function createSoftwareRepositoryStore(pool: Queryable) {
  return {
    async list() {
      const result = await pool.query(`SELECT id,name,type,upstream_url,local_path,publish_url,sync_schedule,enabled,status,last_synced_at,updated_at
        FROM software_repositories ORDER BY type,name`);
      return result.rows.map(map);
    },
    async create(input: SoftwareRepositoryInput) {
      const cluster = await pool.query("SELECT id FROM clusters WHERE name=$1", ["default-cluster"]);
      const clusterId = String(cluster.rows[0]?.id || "");
      if (!clusterId) throw new Error("未找到默认集群");
      const result = await pool.query(`INSERT INTO software_repositories
        (cluster_id,name,type,upstream_url,local_path,publish_url,sync_schedule)
        VALUES ($1,$2,$3,$4,$5,$6,$7)
        RETURNING id,name,type,upstream_url,local_path,publish_url,sync_schedule,enabled,status,last_synced_at,updated_at`,
        [clusterId,input.name,input.type,input.upstreamUrl,input.localPath,input.publishUrl,input.syncSchedule]);
      return map(result.rows[0]);
    },
    async update(id: string, input: SoftwareRepositoryInput) {
      const result = await pool.query(`UPDATE software_repositories SET name=$2,type=$3,upstream_url=$4,local_path=$5,publish_url=$6,sync_schedule=$7,updated_at=now()
        WHERE id=$1 RETURNING id,name,type,upstream_url,local_path,publish_url,sync_schedule,enabled,status,last_synced_at,updated_at`,
        [id,input.name,input.type,input.upstreamUrl,input.localPath,input.publishUrl,input.syncSchedule]);
      return result.rows[0] ? map(result.rows[0]) : null;
    },
    async disable(id: string) {
      const result = await pool.query(`UPDATE software_repositories SET enabled=false,status='disabled',updated_at=now() WHERE id=$1 RETURNING id`, [id]);
      return Boolean(result.rows[0]);
    },
    async enable(id: string) {
      const result = await pool.query(`UPDATE software_repositories SET enabled=true,status='draft',updated_at=now() WHERE id=$1 RETURNING id`, [id]);
      return Boolean(result.rows[0]);
    }
  };
}

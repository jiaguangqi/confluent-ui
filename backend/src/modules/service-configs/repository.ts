import type { Queryable } from "../../db/pool.js";

export type ServiceConfigDraftInput = { config: Record<string, unknown>; changeSummary: string; createdBy: string };

function iso(value: unknown) {
  return value ? new Date(String(value)).toISOString() : "";
}

function map(row: Record<string, unknown>) {
  return {
    serviceId: String(row.service_id), key: String(row.key), name: String(row.name),
    version: row.version === null || row.version === undefined ? 0 : Number(row.version),
    status: String(row.version_status || "none"), config: row.config && typeof row.config === "object" ? row.config as Record<string, unknown> : {},
    changeSummary: String(row.change_summary || ""), createdBy: String(row.created_by || ""),
    createdAt: iso(row.version_created_at), appliedAt: iso(row.applied_at)
  };
}

export function createServiceConfigStore(pool: Queryable) {
  return {
    async list() {
      const result = await pool.query(`SELECT s.id AS service_id,s.key,s.name,v.version,v.status AS version_status,
        v.config,v.change_summary,v.created_by,v.created_at AS version_created_at,v.applied_at
        FROM managed_services s
        LEFT JOIN LATERAL (SELECT version,status,config,change_summary,created_by,created_at,applied_at
          FROM service_config_versions WHERE service_id=s.id ORDER BY version DESC LIMIT 1) v ON true
        ORDER BY s.key`);
      return result.rows.map(map);
    },
    async createValidatedDraft(key: string, input: ServiceConfigDraftInput) {
      const result = await pool.query(`INSERT INTO service_config_versions
        (service_id,version,status,config,validation,change_summary,created_by)
        SELECT s.id,COALESCE(MAX(v.version),0)+1,'validated',$2::jsonb,
          jsonb_build_object('valid',true,'validatedAt',now()),$3,$4
        FROM managed_services s LEFT JOIN service_config_versions v ON v.service_id=s.id
        WHERE s.key=$1 GROUP BY s.id
        RETURNING service_id,version,status AS version_status,config,change_summary,created_by,created_at AS version_created_at,applied_at`,
        [key,JSON.stringify(input.config),input.changeSummary,input.createdBy]);
      if (!result.rows[0]) return null;
      const service = await pool.query("SELECT id AS service_id,key,name FROM managed_services WHERE id=$1", [result.rows[0].service_id]);
      return map({ ...service.rows[0], ...result.rows[0] });
    },
    async getVersion(key: string, version: number) {
      const result = await pool.query(`SELECT v.id,v.service_id,s.key,s.name,v.version,v.status AS version_status,
        v.config,v.change_summary,v.created_by,v.created_at AS version_created_at,v.applied_at
        FROM service_config_versions v JOIN managed_services s ON s.id=v.service_id
        WHERE s.key=$1 AND v.version=$2`, [key, version]);
      return result.rows[0] ? map(result.rows[0]) : null;
    },
    async markApplied(key: string, version: number, validation: Record<string, unknown>) {
      const result = await pool.query(`UPDATE service_config_versions v SET status='applied',applied_at=now(),
        validation = validation || $3::jsonb
        FROM managed_services s WHERE v.service_id=s.id AND s.key=$1 AND v.version=$2
        RETURNING v.service_id,v.version,v.status AS version_status,v.config,v.change_summary,v.created_by,
          v.created_at AS version_created_at,v.applied_at`, [key, version, JSON.stringify(validation)]);
      if (!result.rows[0]) return null;
      const service = await pool.query("SELECT id AS service_id,key,name FROM managed_services WHERE id=$1", [result.rows[0].service_id]);
      return map({ ...service.rows[0], ...result.rows[0] });
    },
    async markFailed(key: string, version: number, validation: Record<string, unknown>) {
      const result = await pool.query(`UPDATE service_config_versions v SET status='failed',
        validation = validation || $3::jsonb
        FROM managed_services s WHERE v.service_id=s.id AND s.key=$1 AND v.version=$2
        RETURNING v.service_id,v.version,v.status AS version_status,v.config,v.change_summary,v.created_by,
          v.created_at AS version_created_at,v.applied_at`, [key, version, JSON.stringify(validation)]);
      if (!result.rows[0]) return null;
      const service = await pool.query("SELECT id AS service_id,key,name FROM managed_services WHERE id=$1", [result.rows[0].service_id]);
      return map({ ...service.rows[0], ...result.rows[0] });
    }
  };
}

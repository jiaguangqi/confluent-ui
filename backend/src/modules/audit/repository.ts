import type { Queryable } from "../../db/pool.js";

export type AuditInput = {
  requestId: string;
  actor: string;
  action: string;
  resourceType: string;
  resourceId: string;
  outcome: "success" | "failure" | "denied";
  details: Record<string, unknown>;
  ipAddress: string;
};

export function createAuditRepository(pool: Queryable) {
  return {
    async record(input: AuditInput) {
      await pool.query(`INSERT INTO audit_events
        (request_id,actor,action,resource_type,resource_id,outcome,details,ip_address)
        VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,NULLIF($8,'')::inet)`, [
        input.requestId, input.actor, input.action, input.resourceType, input.resourceId,
        input.outcome, JSON.stringify(input.details), input.ipAddress
      ]);
    }
  };
}

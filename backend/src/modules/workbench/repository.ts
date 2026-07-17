import type { Queryable } from "../../db/pool.js";

type TransactionClient = Queryable & { release: () => void };
type TransactionPool = Queryable & { connect: () => Promise<TransactionClient> };
function text(value: unknown) { return String(value ?? ""); }
function iso(value: unknown) { return value instanceof Date ? value.toISOString() : text(value); }

export function createWorkbenchRepository(pool: TransactionPool) {
  return {
    async listWorkflows() {
      const result = await pool.query("SELECT * FROM deployments ORDER BY updated_at DESC");
      return result.rows.map((row) => ({ id:text(row.id),name:text(row.name),type:text(row.type),status:text(row.status),currentStage:Number(row.current_stage),templateId:text(row.template_version_id),config:{},createdAt:iso(row.created_at),updatedAt:iso(row.updated_at) }));
    },
    async createWorkflow(input: { name: string; type: "new_cluster" | "add_nodes" | "reinstall_upgrade"; createdBy: string }) {
      const cluster = await pool.query("SELECT id FROM clusters WHERE name='default-cluster'");
      const result = await pool.query(`INSERT INTO deployments (cluster_id,name,type,status,current_stage,created_by)
        VALUES ($1,$2,$3,'draft',1,$4) RETURNING *`,[cluster.rows[0]?.id,input.name,input.type,input.createdBy]);
      const row = result.rows[0];
      return { id:text(row.id),name:text(row.name),type:text(row.type),status:text(row.status),currentStage:Number(row.current_stage),templateId:"",config:{},createdAt:iso(row.created_at),updatedAt:iso(row.updated_at) };
    },
    async updateWorkflow(id: string, input: Record<string, unknown>) {
      const result = await pool.query(`UPDATE deployments SET
        name=COALESCE($2,name),status=COALESCE($3,status),current_stage=COALESCE($4,current_stage),updated_at=now()
        WHERE id=$1 RETURNING *`,[id,input.name || null,input.status || null,input.currentStage || null]);
      if (!result.rows[0]) return null;
      const row = result.rows[0];
      return { id:text(row.id),name:text(row.name),type:text(row.type),status:text(row.status),currentStage:Number(row.current_stage),templateId:text(row.template_version_id),config:{},createdAt:iso(row.created_at),updatedAt:iso(row.updated_at) };
    },
    async listNodePlans() {
      const result = await pool.query(`SELECT n.id,n.name,n.purpose,n.os_profile,n.metadata,
        pxe.mac_address::text AS pxe_mac,host(pxe.ipv4_address) AS ip_address,host(b.address) AS bmc_address,b.privilege,b.method,b.credential_configured,
        COALESCE(array_agg(DISTINCT g.name ORDER BY g.name) FILTER (WHERE g.name IS NOT NULL),'{}') AS groups
        FROM nodes n
        LEFT JOIN node_interfaces pxe ON pxe.node_id=n.id AND pxe.is_pxe=true
        LEFT JOIN bmc_endpoints b ON b.node_id=n.id
        LEFT JOIN node_group_memberships gm ON gm.node_id=n.id LEFT JOIN node_groups g ON g.id=gm.group_id
        GROUP BY n.id,pxe.mac_address,pxe.ipv4_address,b.address,b.privilege,b.method,b.credential_configured ORDER BY n.name`);
      return result.rows.map((row) => {
        const metadata = (row.metadata || {}) as Record<string,unknown>;
        return ({
        id:text(row.id),workflowId:"",hostname:text(row.name),purpose:text(row.purpose),nodeGroups:Array.isArray(row.groups) ? row.groups.map(text) : [],nodeGroup:Array.isArray(row.groups) ? row.groups.map(text).join(",") : "",
        ipAddress:text(row.ip_address),pxeMac:text(row.pxe_mac),bmcAddress:text(row.bmc_address),bmcUserRef:"confluent:protected",bmcPasswordRef:"confluent:protected",rootPasswordRef:"everything:crypted.rootpassword",
        bmcPrivilege:text(row.privilege || "operator"),bmcMethod:text(row.method || "ipmi"),bmcCredentialConfigured:Boolean(row.credential_configured),rootCredentialConfigured:Boolean(metadata.rootCredentialConfigured),
        bootMode:text(metadata.bootMode || "uefi"),hardware:metadata.hardware || {},validation:{ warnings:[] }
      }); });
    }
  };
}

export type WorkbenchRepository = ReturnType<typeof createWorkbenchRepository>;

import type { Queryable } from "../../db/pool.js";

type ResourceSnapshot = {
  nodes: string[];
  groups: Array<{ name: string; members: string[] }>;
};

export type NodePlanningInput = {
  purpose: string;
  roleId: string;
  groups: string[];
  plannedIp: string;
  pxeMac: string;
  bmcAddress: string;
  osProfile: string;
  bootMode: "uefi" | "legacy";
};

export type NodeCreateInput = NodePlanningInput & { name: string; purpose: string };

export type NodeGroupInput = {
  name: string;
  description: string;
  memberExpression: string;
};

export type NodeRoleInput = {
  slug: string;
  name: string;
  description: string;
};

type TransactionClient = Queryable & { release: () => void };
type TransactionPool = Queryable & { connect: () => Promise<TransactionClient> };

function iso(value: unknown) {
  if (value instanceof Date) return value.toISOString();
  return String(value || "");
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

export function createResourceRepository(pool: TransactionPool) {
  async function defaultClusterId(client: Queryable = pool) {
    const result = await client.query("SELECT id FROM clusters WHERE name = $1", ["default-cluster"]);
    const id = String(result.rows[0]?.id || "");
    if (!id) throw new Error("未找到默认集群");
    return id;
  }

  return {
    async findNodeConflicts(input: { name: string; plannedIp: string; pxeMac: string; bmcAddress: string }) {
      const result = await pool.query(`SELECT field,value,owner FROM (
        SELECT 'name' AS field,n.name AS value,n.name AS owner FROM nodes n WHERE n.name=$1
        UNION ALL SELECT 'name',g.name,g.name FROM node_groups g WHERE g.name=$1
        UNION ALL SELECT 'plannedIp',host(i.ipv4_address),n.name FROM node_interfaces i JOIN nodes n ON n.id=i.node_id WHERE i.ipv4_address=NULLIF($2,'')::inet
        UNION ALL SELECT 'pxeMac',i.mac_address::text,n.name FROM node_interfaces i JOIN nodes n ON n.id=i.node_id WHERE i.mac_address=NULLIF($3,'')::macaddr
        UNION ALL SELECT 'bmcAddress',host(b.address),n.name FROM bmc_endpoints b JOIN nodes n ON n.id=b.node_id WHERE b.address=NULLIF($4,'')::inet
      ) conflicts`,[input.name,input.plannedIp,input.pxeMac,input.bmcAddress]);
      return result.rows.map((row) => ({ field:String(row.field),value:String(row.value),existingNode:String(row.owner) }));
    },

    async createNode(input: NodeCreateInput) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const clusterId = await defaultClusterId(client);
        const groupRows = await client.query("SELECT id,name FROM node_groups WHERE cluster_id=$1 AND name=ANY($2::text[])",[clusterId,input.groups]);
        const groupIds = new Map(groupRows.rows.map((row) => [String(row.name),String(row.id)]));
        const missingGroups = input.groups.filter((name) => !groupIds.has(name));
        if (missingGroups.length) throw Object.assign(new Error("节点组不存在"),{ code:"RESOURCE_GROUPS_MISSING",missingGroups });
        const node = await client.query(`INSERT INTO nodes
          (cluster_id,name,purpose,confluent_name,lifecycle_state,os_profile,sync_status,metadata)
          VALUES ($1,$2,$3,$2,'planned',$4,'pending',jsonb_build_object('source','platform','bootMode',$5::text)) RETURNING id`,
          [clusterId,input.name,input.purpose,input.osProfile,input.bootMode]);
        const id = String(node.rows[0]?.id);
        await client.query(`INSERT INTO node_interfaces (node_id,name,mac_address,ipv4_address,is_pxe)
          VALUES ($1,'pxe',NULLIF($2,'')::macaddr,NULLIF($3,'')::inet,true)`,[id,input.pxeMac,input.plannedIp]);
        if (input.bmcAddress) await client.query("INSERT INTO bmc_endpoints (node_id,address) VALUES ($1,$2::inet)",[id,input.bmcAddress]);
        for (const name of input.groups) await client.query("INSERT INTO node_group_memberships (node_id,group_id) VALUES ($1,$2)",[id,groupIds.get(name)]);
        await client.query("COMMIT");
        return { id,name:input.name };
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    },

    async deleteNode(id: string) {
      const result = await pool.query("DELETE FROM nodes WHERE id=$1 RETURNING id",[id]);
      return result.rows.length > 0;
    },

    async getNodePlanning(id: string) {
      const result=await pool.query(`SELECT n.id,n.name,n.purpose,n.os_profile,n.sync_status,
        COALESCE(n.metadata->>'bootMode','uefi') AS boot_mode,
        COALESCE(array_agg(DISTINCT g.name ORDER BY g.name) FILTER (WHERE g.name IS NOT NULL),'{}') AS groups,
        COALESCE(pxe.mac_address::text,'') AS pxe_mac,COALESCE(host(pxe.ipv4_address),'') AS planned_ip,
        COALESCE(host(bmc.address),'') AS bmc_address,COALESCE(role.id::text,'') AS role_id
        FROM nodes n
        LEFT JOIN node_group_memberships ngm ON ngm.node_id=n.id LEFT JOIN node_groups g ON g.id=ngm.group_id
        LEFT JOIN LATERAL (SELECT mac_address,ipv4_address FROM node_interfaces WHERE node_id=n.id AND is_pxe=true ORDER BY created_at LIMIT 1) pxe ON true
        LEFT JOIN bmc_endpoints bmc ON bmc.node_id=n.id
        LEFT JOIN LATERAL (SELECT r.id FROM node_role_assignments a JOIN node_roles r ON r.id=a.role_id WHERE a.node_id=n.id ORDER BY a.is_primary DESC,a.created_at LIMIT 1) role ON true
        WHERE n.id=$1 GROUP BY n.id,pxe.mac_address,pxe.ipv4_address,bmc.address,role.id`,[id]);
      const row=result.rows[0];
      if (!row) return null;
      return {
        id:String(row.id),name:String(row.name),purpose:String(row.purpose || ""),roleId:String(row.role_id || ""),groups:stringArray(row.groups),
        plannedIp:String(row.planned_ip || ""),pxeMac:String(row.pxe_mac || ""),bmcAddress:String(row.bmc_address || ""),
        osProfile:String(row.os_profile || ""),bootMode:String(row.boot_mode) === "legacy" ? "legacy" as const : "uefi" as const,syncStatus:String(row.sync_status)
      };
    },

    async setNodeSyncStatus(id:string,status:"pending" | "synced" | "conflict" | "failed") {
      const result=await pool.query("UPDATE nodes SET sync_status=$2,updated_at=now() WHERE id=$1 RETURNING id",[id,status]);
      return Boolean(result.rows[0]);
    },

    async createMutation(input:{ resourceId:string;action:"create" | "update";desiredState:unknown;previousState:unknown;createdBy:string }) {
      const clusterId=await defaultClusterId();
      const result=await pool.query(`INSERT INTO resource_mutations
        (cluster_id,resource_type,resource_id,action,state,desired_state,previous_state,created_by)
        VALUES ($1,'node',$2,$3,'started',$4::jsonb,$5::jsonb,$6) RETURNING id::text`,
        [clusterId,input.resourceId,input.action,JSON.stringify(input.desiredState),JSON.stringify(input.previousState),input.createdBy]);
      return String(result.rows[0]?.id || "");
    },

    async updateMutation(id:string,state:"started" | "database_applied" | "confluent_applied" | "completed" | "compensating" | "compensated" | "failed",error?:{ code?:string;message?:string }) {
      await pool.query(`UPDATE resource_mutations SET state=$2,error_code=$3,error_message=$4,updated_at=now() WHERE id=$1`,
        [id,state,error?.code || "",error?.message?.slice(0,2000) || ""]);
    },
    async applySnapshot(snapshot: ResourceSnapshot) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const clusterResult = await client.query("SELECT id FROM clusters WHERE name = $1", ["default-cluster"]);
        const clusterId = String(clusterResult.rows[0]?.id || "");
        if (!clusterId) throw new Error("未找到默认集群，无法同步 Confluent 资源");

        await client.query(
          "UPDATE nodes SET sync_status = 'pending', updated_at = now() WHERE cluster_id = $1 AND metadata->>'source' = 'confluent'",
          [clusterId]
        );
        await client.query(
          "UPDATE node_groups SET sync_status = 'pending', updated_at = now() WHERE cluster_id = $1 AND source = 'confluent'",
          [clusterId]
        );

        for (const name of snapshot.nodes) {
          await client.query(`INSERT INTO nodes
            (cluster_id,name,confluent_name,lifecycle_state,sync_status,metadata)
            VALUES ($1,$2,$2,'maintenance','synced','{"source":"confluent"}'::jsonb)
            ON CONFLICT (cluster_id,name) DO UPDATE SET
              confluent_name = EXCLUDED.confluent_name,
              sync_status = 'synced',
              metadata = nodes.metadata || EXCLUDED.metadata,
              updated_at = now()`, [clusterId, name]);
        }
        for (const group of snapshot.groups) {
          await client.query(`INSERT INTO node_groups
            (cluster_id,name,source,sync_status)
            VALUES ($1,$2,'confluent','synced')
            ON CONFLICT (cluster_id,name) DO UPDATE SET
              source = 'confluent', sync_status = 'synced', updated_at = now()`, [clusterId, group.name]);
        }

        const nodeRows = await client.query("SELECT id,name FROM nodes WHERE cluster_id = $1", [clusterId]);
        const groupRows = await client.query("SELECT id,name FROM node_groups WHERE cluster_id = $1", [clusterId]);
        const nodeIds = new Map(nodeRows.rows.map((row) => [String(row.name), String(row.id)]));
        const groupIds = new Map(groupRows.rows.map((row) => [String(row.name), String(row.id)]));
        let memberships = 0;
        for (const group of snapshot.groups) {
          const groupId = groupIds.get(group.name);
          if (!groupId) continue;
          await client.query("DELETE FROM node_group_memberships WHERE group_id = $1", [groupId]);
          for (const nodeName of group.members) {
            const nodeId = nodeIds.get(nodeName);
            if (!nodeId) continue;
            await client.query(`INSERT INTO node_group_memberships (node_id,group_id)
              VALUES ($1,$2) ON CONFLICT (node_id,group_id) DO NOTHING`, [nodeId, groupId]);
            memberships += 1;
          }
        }
        await client.query("COMMIT");
        return { nodes: snapshot.nodes.length, groups: snapshot.groups.length, memberships };
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },

    async listNodes() {
      const result = await pool.query(`SELECT n.id,n.name,n.purpose,n.lifecycle_state,n.power_state,n.os_profile,n.sync_status,n.updated_at,
        COALESCE(array_agg(DISTINCT g.name ORDER BY g.name) FILTER (WHERE g.name IS NOT NULL), '{}') AS groups,
        pxe.mac_address::text AS pxe_mac, host(pxe.ipv4_address) AS planned_ip,
        host(bmc.address) AS bmc_address, COALESCE(bmc.credential_configured,false) AS bmc_ready,
        COALESCE((n.metadata->>'rootCredentialConfigured')::boolean,false) AS root_ready,
        role.id AS role_id, role.name AS role_name
        FROM nodes n
        LEFT JOIN node_group_memberships ngm ON ngm.node_id = n.id
        LEFT JOIN node_groups g ON g.id = ngm.group_id
        LEFT JOIN LATERAL (SELECT mac_address,ipv4_address FROM node_interfaces WHERE node_id=n.id AND is_pxe=true ORDER BY created_at LIMIT 1) pxe ON true
        LEFT JOIN bmc_endpoints bmc ON bmc.node_id=n.id
        LEFT JOIN LATERAL (SELECT r.id,r.name FROM node_role_assignments a
          JOIN node_roles r ON r.id=a.role_id WHERE a.node_id=n.id ORDER BY a.is_primary DESC,a.created_at LIMIT 1) role ON true
        GROUP BY n.id,pxe.mac_address,pxe.ipv4_address,bmc.address,bmc.credential_configured,role.id,role.name
        ORDER BY n.name`);
      return result.rows.map((row) => ({
        id: String(row.id), name: String(row.name), purpose: String(row.purpose || ""),
        lifecycleState: String(row.lifecycle_state), powerState: String(row.power_state), osProfile: String(row.os_profile || ""),
        syncStatus: String(row.sync_status), groups: stringArray(row.groups), pxeMac: String(row.pxe_mac || ""),
        plannedIp: String(row.planned_ip || ""), bmcAddress: String(row.bmc_address || ""), bmcReady: Boolean(row.bmc_ready), rootReady: Boolean(row.root_ready),
        role: row.role_id ? { id: String(row.role_id), name: String(row.role_name || "") } : null, updatedAt: iso(row.updated_at)
      }));
    },

    async listGroups() {
      const result = await pool.query(`SELECT g.id,g.name,g.description,g.member_expression,g.source,g.sync_status,g.updated_at,
        COALESCE(array_agg(n.name ORDER BY n.name) FILTER (WHERE n.name IS NOT NULL), '{}') AS members
        FROM node_groups g
        LEFT JOIN node_group_memberships ngm ON ngm.group_id=g.id
        LEFT JOIN nodes n ON n.id=ngm.node_id
        GROUP BY g.id ORDER BY g.name`);
      return result.rows.map((row) => ({
        id: String(row.id), name: String(row.name), description: String(row.description || ""), memberExpression: String(row.member_expression || ""), source: String(row.source),
        syncStatus: String(row.sync_status), members: stringArray(row.members), updatedAt: iso(row.updated_at)
      }));
    },

    async listRoles() {
      const result = await pool.query(`SELECT r.id,r.slug,r.name,r.description,count(a.node_id) AS node_count
        FROM node_roles r LEFT JOIN node_role_assignments a ON a.role_id=r.id
        GROUP BY r.id ORDER BY r.name`);
      return result.rows.map((row) => ({
        id: String(row.id), slug: String(row.slug), name: String(row.name), description: String(row.description || ""), nodeCount: Number(row.node_count || 0)
      }));
    },

    async updateRuntimeStates(states: Array<{ id:string;power:"on" | "off" | "unknown";lifecycle:"planned" | "installing" | "running" | "powered_off" | "maintenance" | "failed" }>) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (const state of states) await client.query("UPDATE nodes SET power_state=$2,lifecycle_state=$3,updated_at=now() WHERE id=$1",[state.id,state.power,state.lifecycle]);
        await client.query("COMMIT");
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    },

    async updateNode(id: string, input: NodePlanningInput) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const node = await client.query("SELECT id,cluster_id FROM nodes WHERE id=$1 FOR UPDATE", [id]);
        if (!node.rows[0]) { await client.query("ROLLBACK"); return null; }
        const clusterId = String(node.rows[0].cluster_id);
        const groupRows = input.groups.length
          ? await client.query("SELECT id,name FROM node_groups WHERE cluster_id=$1 AND name = ANY($2::text[])", [clusterId, input.groups])
          : { rows: [] };
        const knownGroups = new Map(groupRows.rows.map((row) => [String(row.name), String(row.id)]));
        const missingGroups = input.groups.filter((name) => !knownGroups.has(name));
        if (missingGroups.length) throw Object.assign(new Error("节点组不存在"), { code: "RESOURCE_GROUPS_MISSING", missingGroups });
        const roleRows = input.roleId
          ? await client.query("SELECT id FROM node_roles WHERE cluster_id=$1 AND id=$2", [clusterId, input.roleId])
          : { rows: [] };
        if (input.roleId && !roleRows.rows[0]) throw Object.assign(new Error("节点角色不存在"), { code: "RESOURCE_ROLE_MISSING" });

        await client.query(`UPDATE nodes SET purpose=$2,os_profile=$3,sync_status='pending',
          metadata=metadata || jsonb_build_object('bootMode',$4::text),updated_at=now() WHERE id=$1`,
          [id, input.purpose, input.osProfile, input.bootMode]);
        await client.query("DELETE FROM node_group_memberships WHERE node_id=$1", [id]);
        for (const name of input.groups) {
          await client.query("INSERT INTO node_group_memberships (node_id,group_id) VALUES ($1,$2)", [id, knownGroups.get(name)]);
        }
        await client.query("DELETE FROM node_role_assignments WHERE node_id=$1", [id]);
        if (input.roleId) {
          await client.query("INSERT INTO node_role_assignments (node_id,role_id,is_primary) VALUES ($1,$2,true)", [id,input.roleId]);
        }
        if (input.pxeMac || input.plannedIp) {
          await client.query(`INSERT INTO node_interfaces (node_id,name,mac_address,ipv4_address,is_pxe)
            VALUES ($1,'pxe',NULLIF($2,'')::macaddr,NULLIF($3,'')::inet,true)
            ON CONFLICT (node_id,name) DO UPDATE SET mac_address=EXCLUDED.mac_address,
              ipv4_address=EXCLUDED.ipv4_address,is_pxe=true,updated_at=now()`, [id,input.pxeMac,input.plannedIp]);
        } else {
          await client.query("DELETE FROM node_interfaces WHERE node_id=$1 AND is_pxe=true", [id]);
        }
        if (input.bmcAddress) {
          await client.query(`INSERT INTO bmc_endpoints (node_id,address)
            VALUES ($1,$2::inet) ON CONFLICT (node_id) DO UPDATE SET address=EXCLUDED.address,updated_at=now()`, [id,input.bmcAddress]);
        } else {
          await client.query("DELETE FROM bmc_endpoints WHERE node_id=$1", [id]);
        }
        await client.query("COMMIT");
        return { id };
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally { client.release(); }
    },

    async getNodeCredentialTarget(id: string) {
      const result = await pool.query(`SELECT n.id,n.name,host(bmc.address) AS bmc_address
        FROM nodes n LEFT JOIN bmc_endpoints bmc ON bmc.node_id=n.id WHERE n.id=$1`, [id]);
      const row = result.rows[0];
      return row ? { id: String(row.id), name: String(row.name), bmcAddress: String(row.bmc_address || "") } : null;
    },

    async markBmcCredentialConfigured(id: string, input: { method: "ipmi" | "redfish"; privilege: "user" | "operator" | "administrator" }) {
      const result = await pool.query(`UPDATE bmc_endpoints SET method=$2,privilege=$3,
        username_ref='confluent:bmcuser',password_ref='confluent:bmcpass',credential_configured=true,updated_at=now()
        WHERE node_id=$1 RETURNING node_id`, [id, input.method, input.privilege]);
      if (!result.rows[0]) throw Object.assign(new Error("BMC/IPMI 地址尚未配置"), { code: "BMC_ADDRESS_REQUIRED" });
    },

    async markRootCredentialConfigured(id: string) {
      const result = await pool.query(`UPDATE nodes SET metadata=metadata || '{"rootCredentialConfigured":true}'::jsonb,
        updated_at=now() WHERE id=$1 RETURNING id`, [id]);
      if (!result.rows[0]) throw Object.assign(new Error("节点不存在"), { code: "RESOURCE_NODE_NOT_FOUND" });
    },

    async createGroup(input: NodeGroupInput) {
      const clusterId = await defaultClusterId();
      const result = await pool.query(`INSERT INTO node_groups (cluster_id,name,description,member_expression,source,sync_status)
        VALUES ($1,$2,$3,$4,'platform','pending')
        RETURNING id,name,description,member_expression,source,sync_status,updated_at`,
        [clusterId,input.name,input.description,input.memberExpression]);
      return result.rows[0];
    },

    async updateGroup(id: string, input: NodeGroupInput) {
      const result = await pool.query(`UPDATE node_groups SET name=$2,description=$3,member_expression=$4,
        sync_status='pending',updated_at=now() WHERE id=$1
        RETURNING id,name,description,member_expression,source,sync_status,updated_at`,
        [id,input.name,input.description,input.memberExpression]);
      return result.rows[0] || null;
    },

    async deleteGroup(id: string) {
      const membership = await pool.query("SELECT count(*) AS count FROM node_group_memberships WHERE group_id=$1", [id]);
      if (Number(membership.rows[0]?.count || 0) > 0) throw Object.assign(new Error("节点组仍有关联节点"), { code: "RESOURCE_GROUP_IN_USE" });
      const result = await pool.query("DELETE FROM node_groups WHERE id=$1 RETURNING id", [id]);
      return Boolean(result.rows[0]);
    },

    async createRole(input: NodeRoleInput) {
      const clusterId = await defaultClusterId();
      const result = await pool.query(`INSERT INTO node_roles (cluster_id,slug,name,description) VALUES ($1,$2,$3,$4)
        RETURNING id,slug,name,description`, [clusterId,input.slug,input.name,input.description]);
      return result.rows[0];
    },

    async updateRole(id: string, input: NodeRoleInput) {
      const result = await pool.query(`UPDATE node_roles SET slug=$2,name=$3,description=$4,updated_at=now() WHERE id=$1
        RETURNING id,slug,name,description`, [id,input.slug,input.name,input.description]);
      return result.rows[0] || null;
    },

    async deleteRole(id: string) {
      const assigned = await pool.query("SELECT count(*) AS count FROM node_role_assignments WHERE role_id=$1", [id]);
      if (Number(assigned.rows[0]?.count || 0) > 0) throw Object.assign(new Error("角色仍有关联节点"), { code: "RESOURCE_ROLE_IN_USE" });
      const result = await pool.query("DELETE FROM node_roles WHERE id=$1 RETURNING id", [id]);
      return Boolean(result.rows[0]);
    }
  };
}

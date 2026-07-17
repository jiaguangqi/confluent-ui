import type { Queryable } from "../../db/pool.js";
import type { DashboardAlert, DashboardTask, NodeSummary } from "./service.js";

function iso(value: unknown) {
  if (value instanceof Date) return value.toISOString();
  return String(value || "");
}

function mapTask(row: Record<string, unknown>): DashboardTask {
  return {
    id: String(row.id),
    name: String(row.name),
    status: String(row.status),
    progress: Number(row.progress || 0),
    target: String(row.target_expression || ""),
    stage: String(row.stage || ""),
    createdAt: iso(row.created_at)
  };
}

export function createDashboardRepository(pool: Queryable) {
  return {
    async getRoleCount() {
      const result = await pool.query("SELECT count(*) AS count FROM node_roles");
      return Number(result.rows[0]?.count || 0);
    },
    async getNodeSummary(): Promise<NodeSummary> {
      const result = await pool.query("SELECT lifecycle_state, count(*) AS count FROM nodes GROUP BY lifecycle_state");
      const summary: NodeSummary = { running: 0, installing: 0, poweredOff: 0, maintenance: 0 };
      for (const row of result.rows) {
        const count = Number(row.count || 0);
        if (row.lifecycle_state === "running") summary.running += count;
        else if (row.lifecycle_state === "installing") summary.installing += count;
        else if (row.lifecycle_state === "powered_off") summary.poweredOff += count;
        else summary.maintenance += count;
      }
      return summary;
    },
    async getActiveTasks() {
      const result = await pool.query(`SELECT id,name,status,progress,target_expression,config->>'stage' AS stage,created_at
        FROM jobs WHERE status IN ('queued','running') ORDER BY created_at DESC LIMIT 10`);
      return result.rows.map(mapTask);
    },
    async getRecentTasks() {
      const result = await pool.query(`SELECT id,name,status,progress,target_expression,config->>'stage' AS stage,created_at
        FROM jobs WHERE status IN ('completed','failed','cancelled') ORDER BY created_at DESC LIMIT 10`);
      return result.rows.map(mapTask);
    },
    async getOpenAlerts(): Promise<DashboardAlert[]> {
      const result = await pool.query(`SELECT id,severity,title,message,source_type,source_id,last_seen_at
        FROM alerts WHERE status IN ('open','acknowledged') ORDER BY
        CASE severity WHEN 'critical' THEN 0 WHEN 'warning' THEN 1 ELSE 2 END, last_seen_at DESC LIMIT 20`);
      return result.rows.map((row) => ({
        id: String(row.id),
        severity: String(row.severity) as DashboardAlert["severity"],
        title: String(row.title),
        message: String(row.message),
        source: `${String(row.source_type)}:${String(row.source_id)}`,
        createdAt: iso(row.last_seen_at)
      }));
    }
  };
}

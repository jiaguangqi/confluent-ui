import type { Queryable } from "../../db/pool.js";
import { readLegacySnapshot } from "../migration/legacy-preview.js";

type LegacyJobRow = Record<string, unknown>;
type JobStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

type DeploymentState = {
  status: JobStatus;
  progress: number;
  stage: string;
  message: string;
};

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const statuses = new Set<JobStatus>(["queued", "running", "completed", "failed", "cancelled"]);

function text(value: unknown) {
  return String(value ?? "").trim();
}

function timestamp(value: unknown, fallback: string | null = null) {
  const raw = text(value);
  return raw && !Number.isNaN(Date.parse(raw)) ? new Date(raw).toISOString() : fallback;
}

function jsonRecord(value: unknown): Record<string, unknown> {
  try {
    const parsed = JSON.parse(text(value) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

function boundedProgress(value: unknown) {
  const progress = Number(value);
  return Number.isFinite(progress) ? Math.max(0, Math.min(100, Math.round(progress))) : 0;
}

function riskLevel(type: string) {
  if (["reinstall", "reinstall_prepare", "run_command"].includes(type)) return "critical";
  if (["power_off", "power_reset", "boot_pxe", "boot_disk", "run_script"].includes(type)) return "high";
  return "medium";
}

export function reconcileDeploymentState(output: string): DeploymentState | null {
  const lines = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (!lines.length) return null;
  if (lines.some((line) => /\b(failed|error|exception)\b/i.test(line))) {
    return { status: "failed", progress: 0, stage: "安装失败", message: "Confluent 报告操作系统安装失败，请查看节点安装日志。" };
  }
  if (lines.every((line) => /:\s*completed:/i.test(line))) {
    return { status: "completed", progress: 100, stage: "安装完成", message: "Confluent 已确认操作系统安装完成。" };
  }
  if (lines.some((line) => /\binstalling\b/i.test(line))) {
    return { status: "running", progress: 65, stage: "正在安装操作系统", message: "Confluent 正在安装操作系统。" };
  }
  if (lines.some((line) => /:\s*pending:/i.test(line))) {
    return { status: "running", progress: 25, stage: "等待 PXE 启动", message: "部署已准备，等待节点进入 PXE 安装。" };
  }
  return null;
}

export async function syncLegacyJobRows(input: {
  pool: Queryable;
  jobs: LegacyJobRow[];
  deploymentStatus?: (target: string) => Promise<string>;
}) {
  const cluster = await input.pool.query("SELECT id::text FROM clusters ORDER BY created_at ASC LIMIT 1");
  const clusterId = text(cluster.rows[0]?.id);
  if (!clusterId) throw new Error("任务同步失败：平台尚未创建集群记录。");
  let synced = 0;
  let skipped = 0;
  for (const row of input.jobs) {
    const id = text(row.id);
    const type = text(row.type);
    const name = text(row.name);
    if (!uuidPattern.test(id) || !type || !name) { skipped += 1; continue; }
    const target = jsonRecord(row.target_json);
    const targetExpression = text(target.expression);
    let status = statuses.has(text(row.status) as JobStatus) ? text(row.status) as JobStatus : "queued";
    let progress = boundedProgress(row.progress);
    let stage = status === "completed" ? "命令执行完成" : status === "running" ? "正在执行" : "等待执行";
    let message = text(row.message);
    if (["reinstall", "reinstall_prepare"].includes(type) && targetExpression && input.deploymentStatus) {
      try {
        const deployment = reconcileDeploymentState(await input.deploymentStatus(targetExpression));
        if (deployment) ({ status, progress, stage, message } = deployment);
      } catch {
        // Confluent 状态暂不可读时保留旧任务状态，下次总览刷新会再次核对。
      }
    }
    const createdAt = timestamp(row.created_at, new Date().toISOString()) as string;
    const startedAt = timestamp(row.started_at);
    const finishedAt = status === "completed" || status === "failed" || status === "cancelled"
      ? timestamp(row.finished_at, timestamp(row.updated_at, createdAt))
      : null;
    const updatedAt = timestamp(row.updated_at, createdAt) as string;
    await input.pool.query(`INSERT INTO jobs (
        id,cluster_id,type,name,target_expression,status,progress,risk_level,idempotency_key,config,message,created_by,
        started_at,finished_at,created_at,updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12,$13,$14,$15,$16)
      ON CONFLICT (id) DO UPDATE SET
        status=EXCLUDED.status,progress=EXCLUDED.progress,config=EXCLUDED.config,message=EXCLUDED.message,
        started_at=COALESCE(jobs.started_at,EXCLUDED.started_at),finished_at=EXCLUDED.finished_at,updated_at=EXCLUDED.updated_at`, [
      id, clusterId, type, name, targetExpression, status, progress, riskLevel(type), `legacy-sqlite:${id}`,
      JSON.stringify({ source: "legacy-sqlite", legacyJobId: id, stage }), message, text(row.created_by) || "system",
      startedAt, finishedAt, createdAt, updatedAt
    ]);
    synced += 1;
  }
  return { scanned: input.jobs.length, synced, skipped };
}

export function createLegacyJobSyncService(input: {
  databasePath: string;
  pool: Queryable;
  deploymentStatus?: (target: string) => Promise<string>;
}) {
  let running: Promise<{ scanned: number; synced: number; skipped: number }> | null = null;
  return {
    async sync() {
      if (running) return running;
      running = (async () => {
        const { snapshot } = await readLegacySnapshot(input.databasePath);
        // SQLite 任务在命令返回后不再变化，但 Confluent 安装会继续推进；每次总览刷新都需重新核对部署状态。
        return syncLegacyJobRows({ pool: input.pool, jobs: snapshot.jobs, deploymentStatus: input.deploymentStatus });
      })();
      try { return await running; }
      finally { running = null; }
    }
  };
}

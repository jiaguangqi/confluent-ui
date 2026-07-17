import { createHash } from "node:crypto";
import type { Queryable } from "../../db/pool.js";
import { AppError } from "../../shared/errors.js";

type TransactionClient = Queryable & { release: () => void };
type TransactionPool = Queryable & { connect: () => Promise<TransactionClient> };

export type OperationCommandName = "nodepower" | "nodeboot" | "nodeshell" | "nodeapply" | "nodedeploy";
export type OperationTargetStatus = "queued" | "running" | "completed" | "failed" | "skipped" | "cancelled";

export type ClaimedOperation = {
  commandId: string;
  jobId: string;
  type: string;
  command: OperationCommandName;
  args: string[];
  nodes: string[];
  profileName: string;
  attempt: number;
  maxAttempts: number;
  acceptanceDeadlineAt: string;
  leaseOwner: string;
  leaseGeneration: number;
  recoveredFromStaleLease: boolean;
};

export type TargetObservation = {
  node: string;
  status: OperationTargetStatus;
  stage: string;
  progress: number;
  message: string;
  eventType: string;
  details?: Record<string, unknown>;
};

function text(value: unknown) { return String(value ?? ""); }
function stringList(value: unknown): string[] { return Array.isArray(value) ? value.map(String) : []; }
function jsonRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

const replaySafeTypes = new Set(["power_on","power_off","boot_pxe","boot_disk"]);
const observationRecoveryTypes = new Set(["reinstall","reinstall_prepare"]);

function operationFingerprint(input: {
  type: unknown;
  name: unknown;
  target: unknown;
  risk: unknown;
  nodes: unknown;
  command: unknown;
  args: unknown;
  profileName?: unknown;
}) {
  const payload = {
    type:text(input.type),name:text(input.name),target:text(input.target),risk:text(input.risk),
    nodes:stringList(input.nodes).sort(),command:text(input.command),args:stringList(input.args),profileName:text(input.profileName)
  };
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export function createOperationRepository(pool: TransactionPool) {
  async function appendEvent(
    client: Queryable,
    input: { jobId: string; nodeId?: string | null; stream?: "system" | "stdout" | "stderr"; eventType: string; eventKey?: string; message: string; details?: Record<string, unknown> }
  ) {
    await client.query(`INSERT INTO job_events (job_id,node_id,stream,event_type,event_key,message,details)
      VALUES ($1,$2,$3,$4,NULLIF($5,''),$6,$7::jsonb)
      ON CONFLICT (event_key) WHERE event_key IS NOT NULL DO NOTHING`, [
      input.jobId,input.nodeId || null,input.stream || "system",input.eventType,input.eventKey || "",input.message,JSON.stringify(input.details || {})
    ]);
  }

  async function aggregateJob(client: Queryable, jobId: string, lease?: { commandId:string;owner:string;generation:number;nextDelayMs:number }) {
    const summary = await client.query(`SELECT
      count(*)::int AS total,
      count(*) FILTER (WHERE status='completed')::int AS completed,
      count(*) FILTER (WHERE status='failed')::int AS failed,
      count(*) FILTER (WHERE status IN ('queued','running'))::int AS active,
      COALESCE(round(avg(progress)),0)::int AS progress
      FROM job_targets WHERE job_id=$1`,[jobId]);
    const row = summary.rows[0] || {};
    const total = Number(row.total || 0);
    const completed = Number(row.completed || 0);
    const failed = Number(row.failed || 0);
    const active = Number(row.active || 0);
    const progress = Number(row.progress || 0);
    if (total > 0 && active === 0 && completed + failed === total) {
      const success = failed === 0;
      const message = success ? "所有节点均已通过安装后验收。" : `${failed} 个节点未通过安装后验收。`;
      await client.query(`UPDATE jobs SET status=$2,progress=$3,message=$4,finished_at=now(),last_heartbeat_at=now(),updated_at=now()
        WHERE id=$1`,[jobId,success ? "completed" : "failed",success ? 100 : progress,message]);
      await client.query(`UPDATE operation_commands SET state=$2,lease_owner=NULL,lease_expires_at=NULL,heartbeat_at=now(),updated_at=now()
        WHERE job_id=$1`,[jobId,success ? "completed" : "failed"]);
      await appendEvent(client,{ jobId,eventType:success ? "job.completed" : "job.failed",eventKey:`${jobId}:terminal`,message,details:{ total,completed,failed } });
      return { terminal:true,success,progress:success ? 100 : progress };
    }
    await client.query(`UPDATE jobs SET progress=$2,message=$3,last_heartbeat_at=now(),updated_at=now() WHERE id=$1`,[
      jobId,progress,failed ? `${failed} 个节点验收失败，其余节点继续检查。` : "正在核对逐节点安装状态和安装后验收结果。"
    ]);
    if (lease) {
      await client.query(`UPDATE operation_commands SET lease_owner=NULL,lease_expires_at=NULL,heartbeat_at=now(),
        available_at=now()+($5::text || ' milliseconds')::interval,updated_at=now()
        WHERE id=$1 AND job_id=$2 AND lease_owner=$3 AND lease_generation=$4`,[
        lease.commandId,jobId,lease.owner,lease.generation,String(Math.max(lease.nextDelayMs,1_000))
      ]);
    }
    return { terminal:false,success:false,progress };
  }

  async function failUncertainExecution(client: Queryable,row: Record<string,unknown>,message: string) {
    await client.query(`UPDATE operation_commands SET state='failed',last_error=$2,lease_owner=NULL,lease_expires_at=NULL,
      heartbeat_at=now(),updated_at=now() WHERE id=$1`,[row.id,message]);
    await client.query(`UPDATE jobs SET status='failed',message=$2,finished_at=now(),last_heartbeat_at=now(),updated_at=now()
      WHERE id=$1`,[row.job_id,message]);
    await client.query(`UPDATE job_targets SET status='failed',stage='manual_review_required',message=$2,finished_at=now(),last_observed_at=now()
      WHERE job_id=$1 AND status IN ('queued','running')`,[row.job_id,message]);
    await appendEvent(client,{ jobId:text(row.job_id),stream:"stderr",eventType:"worker.outcome_unknown",
      eventKey:`${text(row.job_id)}:terminal`,message,details:{ previousLeaseOwner:text(row.lease_owner),operationType:text(row.type) } });
  }

  return {
    async create(input: {
      type: string;
      name: string;
      target: string;
      risk: "low" | "medium" | "high" | "critical";
      nodes: string[];
      command: OperationCommandName;
      args: string[];
      profileName?: string;
      idempotencyKey: string;
      createdBy: string;
      maxAttempts?: number;
      acceptanceTimeoutMs?: number;
    }) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const requestFingerprint = operationFingerprint(input);
        const existing = await client.query(`SELECT id,status,type,name,target_expression,risk_level,config,request_fingerprint
          FROM jobs WHERE created_by=$1 AND idempotency_key=$2 FOR UPDATE`,[input.createdBy,input.idempotencyKey]);
        if (existing.rows[0]) {
          const row = existing.rows[0];
          const existingConfig = jsonRecord(row.config);
          const existingFingerprint = text(row.request_fingerprint) || operationFingerprint({
            type:row.type,name:row.name,target:row.target_expression,risk:row.risk_level,
            nodes:existingConfig.nodes,command:existingConfig.command,args:existingConfig.args,profileName:existingConfig.profileName
          });
          if (existingFingerprint !== requestFingerprint) {
            throw new AppError(409,"IDEMPOTENCY_KEY_REUSED","同一幂等键已用于不同的批量操作，请刷新页面后重新提交。",{
              idempotencyKey:input.idempotencyKey,existingJobId:text(row.id)
            });
          }
          if (!text(row.request_fingerprint)) {
            await client.query("UPDATE jobs SET request_fingerprint=$2,updated_at=now() WHERE id=$1",[row.id,requestFingerprint]);
          }
          await client.query("COMMIT");
          return { id:text(row.id),status:text(row.status),reused:true };
        }
        const cluster = await client.query("SELECT id FROM clusters WHERE name='default-cluster'");
        const clusterId = text(cluster.rows[0]?.id);
        if (!clusterId) throw new Error("未找到默认集群");
        for (const nodeName of input.nodes) {
          await client.query(`INSERT INTO nodes (cluster_id,name,confluent_name,lifecycle_state,sync_status,metadata)
            VALUES ($1,$2,$2,'maintenance','pending','{"source":"confluent"}'::jsonb)
            ON CONFLICT (cluster_id,name) DO NOTHING`,[clusterId,nodeName]);
        }
        const maxAttempts = Math.min(Math.max(input.maxAttempts || 3,1),20);
        const acceptanceDeadline = ["reinstall","reinstall_prepare"].includes(input.type)
          ? new Date(Date.now() + Math.max(input.acceptanceTimeoutMs || 4 * 60 * 60 * 1000,15 * 60 * 1000)).toISOString()
          : null;
        const job = await client.query(`INSERT INTO jobs
          (cluster_id,type,name,target_expression,status,progress,risk_level,idempotency_key,request_fingerprint,config,message,created_by,max_attempts,acceptance_deadline_at)
          VALUES ($1,$2,$3,$4,'queued',0,$5,$6,$7,$8::jsonb,'任务已写入 PostgreSQL 持久化队列。',$9,$10,$11) RETURNING id,status`,[
          clusterId,input.type,input.name,input.target,input.risk,input.idempotencyKey,
          requestFingerprint,JSON.stringify({ command:input.command,args:input.args,nodes:input.nodes,profileName:input.profileName || "" }),
          input.createdBy,maxAttempts,acceptanceDeadline
        ]);
        const id = text(job.rows[0]?.id);
        const nodes = await client.query("SELECT id,name FROM nodes WHERE cluster_id=$1 AND name=ANY($2::text[])",[clusterId,input.nodes]);
        const nodeIds = new Map(nodes.rows.map((row) => [text(row.name),text(row.id)]));
        for (const nodeName of input.nodes) {
          const nodeId = nodeIds.get(nodeName);
          if (!nodeId) throw new Error(`节点 ${nodeName} 无法写入任务目标。`);
          await client.query(`INSERT INTO job_targets (job_id,node_id,status,stage,progress,message)
            VALUES ($1,$2,'queued','queued',0,'等待独立 Worker 领取。')`,[id,nodeId]);
          await appendEvent(client,{ jobId:id,nodeId,eventType:"target.queued",eventKey:`${id}:${nodeName}:queued`,message:"节点任务已进入持久化队列。",details:{ node:nodeName } });
        }
        await client.query(`INSERT INTO operation_commands (job_id,command,args,max_attempts)
          VALUES ($1,$2,$3::jsonb,$4)`,[id,input.command,JSON.stringify(input.args),maxAttempts]);
        await appendEvent(client,{ jobId:id,eventType:"job.queued",eventKey:`${id}:queued`,message:"任务已写入持久化队列。",details:{ idempotencyKey:input.idempotencyKey } });
        await client.query("COMMIT");
        return { id,status:text(job.rows[0]?.status),reused:false };
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    },

    async claimNext(workerId: string, leaseMs: number): Promise<ClaimedOperation | null> {
      const client = await pool.connect();
      try {
        for (;;) {
          await client.query("BEGIN");
          const selected = await client.query(`SELECT c.id,c.job_id,c.command,c.args,c.state,c.attempts,c.max_attempts,c.lease_owner,
            c.lease_expires_at,c.lease_generation,j.type,j.config,j.acceptance_deadline_at
            FROM operation_commands c JOIN jobs j ON j.id=c.job_id
            WHERE j.status NOT IN ('completed','failed','cancelled') AND (
              (c.state='queued' AND c.available_at<=now()) OR
              (c.state='running' AND c.lease_expires_at<now())
            )
            ORDER BY c.available_at,c.created_at
            FOR UPDATE OF c SKIP LOCKED LIMIT 1`);
          const row = selected.rows[0];
          if (!row) { await client.query("COMMIT"); return null; }
          const recovered = text(row.state) === "running";
          const exhausted = Number(row.attempts || 0) >= Number(row.max_attempts || 3);
          if (recovered && observationRecoveryTypes.has(text(row.type))) {
            const message = "Worker 在 PXE 命令返回前中断；为避免重复重装，任务已转为只读状态核验，不会自动重放命令。";
            await client.query(`UPDATE operation_commands SET state='waiting_acceptance',last_error=$2,
              lease_owner=NULL,lease_expires_at=NULL,heartbeat_at=now(),available_at=now(),updated_at=now() WHERE id=$1`,[row.id,message]);
            await client.query(`UPDATE jobs SET status='running',progress=GREATEST(progress,20),message=$2,
              last_heartbeat_at=now(),updated_at=now() WHERE id=$1`,[row.job_id,message]);
            await client.query(`UPDATE job_targets SET status='running',stage='recovery_check',progress=GREATEST(progress,20),
              message=$2,last_observed_at=now() WHERE job_id=$1 AND status IN ('queued','running')`,[row.job_id,message]);
            await appendEvent(client,{ jobId:text(row.job_id),eventType:"worker.reinstall_observation_recovery",
              eventKey:`${text(row.job_id)}:reinstall-observation-recovery`,message,
              details:{ previousLeaseOwner:text(row.lease_owner),attempts:Number(row.attempts || 0) } });
            await client.query("COMMIT");
            continue;
          }
          if ((recovered && !replaySafeTypes.has(text(row.type))) || exhausted) {
            const message = exhausted
              ? "Worker 重启恢复时发现任务已达到最大尝试次数，已停止自动执行，请人工核对节点状态。"
              : "Worker 在命令执行期间中断，结果无法安全判定；为避免重复执行非幂等操作，任务已停止并等待人工核对。";
            await failUncertainExecution(client,row,message);
            await client.query("COMMIT");
            continue;
          }
          const leaseUntil = new Date(Date.now() + Math.max(leaseMs,5_000)).toISOString();
          const claimed = await client.query(`UPDATE operation_commands SET state='running',attempts=attempts+1,
            lease_owner=$2,lease_generation=lease_generation+1,lease_expires_at=$3,heartbeat_at=now(),
            dispatch_started_at=COALESCE(dispatch_started_at,now()),updated_at=now() WHERE id=$1
            RETURNING attempts,max_attempts,lease_generation`,[row.id,workerId,leaseUntil]);
          await client.query(`UPDATE jobs SET status='running',progress=GREATEST(progress,5),message='独立 Worker 已领取任务。',
            started_at=COALESCE(started_at,now()),last_heartbeat_at=now(),updated_at=now() WHERE id=$1`,[row.job_id]);
          await client.query(`UPDATE job_targets SET status='running',stage='dispatching',progress=GREATEST(progress,5),
            message='正在向 Confluent 提交命令。',started_at=COALESCE(started_at,now()),last_observed_at=now()
            WHERE job_id=$1 AND status IN ('queued','running')`,[row.job_id]);
          const generation = Number(claimed.rows[0]?.lease_generation || 0);
          await appendEvent(client,{ jobId:text(row.job_id),eventType:recovered ? "worker.recovered" : "worker.claimed",
            message:recovered ? `Worker ${workerId} 已恢复可安全重放的过期任务。` : `Worker ${workerId} 已领取任务。`,
            details:{ workerId,attempt:Number(claimed.rows[0]?.attempts || 1),leaseGeneration:generation } });
          await client.query("COMMIT");
          const config = jsonRecord(row.config);
          return {
            commandId:text(row.id),jobId:text(row.job_id),type:text(row.type),command:text(row.command) as OperationCommandName,
            args:stringList(row.args),nodes:stringList(config.nodes),profileName:text(config.profileName),
            attempt:Number(claimed.rows[0]?.attempts || 1),maxAttempts:Number(claimed.rows[0]?.max_attempts || 3),
            acceptanceDeadlineAt:row.acceptance_deadline_at ? new Date(row.acceptance_deadline_at as string | Date).toISOString() : "",
            leaseOwner:workerId,leaseGeneration:generation,recoveredFromStaleLease:recovered
          };
        }
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    },

    async heartbeat(command: Pick<ClaimedOperation,"commandId" | "leaseOwner" | "leaseGeneration">, leaseMs: number) {
      const leaseUntil = new Date(Date.now() + Math.max(leaseMs,5_000)).toISOString();
      const result = await pool.query(`UPDATE operation_commands SET heartbeat_at=now(),lease_expires_at=$4,updated_at=now()
        WHERE id=$1 AND lease_owner=$2 AND lease_generation=$3 AND state IN ('running','waiting_acceptance') RETURNING id`,[
        command.commandId,command.leaseOwner,command.leaseGeneration,leaseUntil
      ]);
      return Boolean(result.rows[0]);
    },

    async completeDispatch(command: ClaimedOperation, output: string) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        if (["reinstall","reinstall_prepare"].includes(command.type)) {
          const fenced = await client.query(`UPDATE operation_commands SET state='waiting_acceptance',result=$2::jsonb,
            lease_owner=NULL,lease_expires_at=NULL,heartbeat_at=now(),dispatch_completed_at=now(),available_at=now(),updated_at=now()
            WHERE id=$1 AND lease_owner=$3 AND lease_generation=$4 RETURNING id`,[
            command.commandId,JSON.stringify({ commandOutput:output.slice(0,32_000) }),command.leaseOwner,command.leaseGeneration
          ]);
          if (!fenced.rows[0]) { await client.query("ROLLBACK"); return false; }
          await client.query(`UPDATE jobs SET status='running',progress=20,message='PXE 配置已生成，等待节点启动并完成安装后验收。',
            last_heartbeat_at=now(),updated_at=now() WHERE id=$1`,[command.jobId]);
          await client.query(`UPDATE job_targets SET status='running',stage='waiting_boot',progress=20,
            message='等待节点进入 PXE 安装。',last_observed_at=now() WHERE job_id=$1 AND status='running'`,[command.jobId]);
          await appendEvent(client,{ jobId:command.jobId,stream:"stdout",eventType:"pxe.prepared",eventKey:`${command.jobId}:pxe.prepared`,message:"Confluent 已生成 PXE 部署配置，任务进入安装监控。",details:{ output:output.slice(0,4_000) } });
        } else {
          const message = output.trim() || "Confluent 命令已执行完成。";
          const fenced = await client.query(`UPDATE operation_commands SET state='completed',result=$2::jsonb,
            lease_owner=NULL,lease_expires_at=NULL,heartbeat_at=now(),dispatch_completed_at=now(),updated_at=now()
            WHERE id=$1 AND lease_owner=$3 AND lease_generation=$4 RETURNING id`,[
            command.commandId,JSON.stringify({ commandOutput:output.slice(0,32_000) }),command.leaseOwner,command.leaseGeneration
          ]);
          if (!fenced.rows[0]) { await client.query("ROLLBACK"); return false; }
          await client.query(`UPDATE jobs SET status='completed',progress=100,message=$2,finished_at=now(),
            last_heartbeat_at=now(),updated_at=now() WHERE id=$1`,[command.jobId,message]);
          await client.query(`UPDATE job_targets SET status='completed',stage='completed',progress=100,message=$2,
            finished_at=now(),last_observed_at=now() WHERE job_id=$1`,[command.jobId,message]);
          await appendEvent(client,{ jobId:command.jobId,stream:"stdout",eventType:"job.completed",eventKey:`${command.jobId}:terminal`,message,details:{ output:output.slice(0,4_000) } });
        }
        await client.query("COMMIT");
        return true;
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    },

    async retryOrFail(command: ClaimedOperation, reason: string) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        if (observationRecoveryTypes.has(command.type)) {
          const message = `PXE 命令执行结果无法确定：${reason.slice(0,1_000)}。为避免重复重装，任务已转为状态核验。`;
          const fenced = await client.query(`UPDATE operation_commands SET state='waiting_acceptance',last_error=$2,
            lease_owner=NULL,lease_expires_at=NULL,heartbeat_at=now(),available_at=now(),updated_at=now()
            WHERE id=$1 AND lease_owner=$3 AND lease_generation=$4 RETURNING id`,[
            command.commandId,reason.slice(0,4_000),command.leaseOwner,command.leaseGeneration
          ]);
          if (!fenced.rows[0]) { await client.query("ROLLBACK"); return false; }
          await client.query(`UPDATE jobs SET status='running',progress=GREATEST(progress,20),message=$2,
            last_heartbeat_at=now(),updated_at=now() WHERE id=$1`,[command.jobId,message]);
          await client.query(`UPDATE job_targets SET status='running',stage='recovery_check',progress=GREATEST(progress,20),
            message=$2,last_observed_at=now() WHERE job_id=$1 AND status IN ('queued','running')`,[command.jobId,message]);
          await appendEvent(client,{ jobId:command.jobId,stream:"stderr",eventType:"pxe.dispatch_outcome_unknown",
            eventKey:`${command.jobId}:dispatch-outcome-unknown:${command.leaseGeneration}`,message,
            details:{ attempt:command.attempt,maxAttempts:command.maxAttempts } });
          await client.query("COMMIT");
          return true;
        }
        const terminal = command.attempt >= command.maxAttempts;
        if (terminal) {
          const fenced = await client.query(`UPDATE operation_commands SET state='failed',last_error=$2,lease_owner=NULL,
            lease_expires_at=NULL,heartbeat_at=now(),updated_at=now()
            WHERE id=$1 AND lease_owner=$3 AND lease_generation=$4 RETURNING id`,[
            command.commandId,reason.slice(0,4_000),command.leaseOwner,command.leaseGeneration
          ]);
          if (!fenced.rows[0]) { await client.query("ROLLBACK"); return false; }
          await client.query(`UPDATE jobs SET status='failed',progress=0,message=$2,finished_at=now(),updated_at=now() WHERE id=$1`,[command.jobId,reason.slice(0,4_000)]);
          await client.query(`UPDATE job_targets SET status='failed',stage='dispatch_failed',progress=0,message=$2,
            finished_at=now(),last_observed_at=now() WHERE job_id=$1 AND status IN ('queued','running')`,[command.jobId,reason.slice(0,4_000)]);
          await appendEvent(client,{ jobId:command.jobId,stream:"stderr",eventType:"job.failed",eventKey:`${command.jobId}:terminal`,message:reason,details:{ attempt:command.attempt,maxAttempts:command.maxAttempts } });
        } else {
          const delaySeconds = Math.min(300,Math.max(5,2 ** command.attempt * 5));
          const fenced = await client.query(`UPDATE operation_commands SET state='queued',available_at=now()+($2::text || ' seconds')::interval,
            last_error=$3,lease_owner=NULL,lease_expires_at=NULL,heartbeat_at=now(),updated_at=now()
            WHERE id=$1 AND lease_owner=$4 AND lease_generation=$5 RETURNING id`,[
            command.commandId,String(delaySeconds),reason.slice(0,4_000),command.leaseOwner,command.leaseGeneration
          ]);
          if (!fenced.rows[0]) { await client.query("ROLLBACK"); return false; }
          await client.query(`UPDATE jobs SET status='queued',message=$2,last_heartbeat_at=now(),updated_at=now() WHERE id=$1`,[
            command.jobId,`执行失败，将在 ${delaySeconds} 秒后重试（${command.attempt}/${command.maxAttempts}）。`
          ]);
          await client.query(`UPDATE job_targets SET status='queued',stage='retry_wait',message=$2,last_observed_at=now()
            WHERE job_id=$1 AND status IN ('queued','running')`,[command.jobId,`暂时失败，等待第 ${command.attempt + 1} 次执行。`]);
          await appendEvent(client,{ jobId:command.jobId,stream:"stderr",eventType:"worker.retry_scheduled",message:reason,details:{ attempt:command.attempt,maxAttempts:command.maxAttempts,delaySeconds } });
        }
        await client.query("COMMIT");
        return true;
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    },

    async claimAcceptance(workerId: string, leaseMs: number): Promise<ClaimedOperation | null> {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const selected = await client.query(`SELECT c.id,c.job_id,c.command,c.args,c.attempts,c.max_attempts,j.type,j.config,j.acceptance_deadline_at
          FROM operation_commands c JOIN jobs j ON j.id=c.job_id
          WHERE c.state='waiting_acceptance' AND j.status='running'
            AND c.available_at<=now()
            AND (c.lease_expires_at IS NULL OR c.lease_expires_at<now())
          ORDER BY c.updated_at,c.created_at FOR UPDATE OF c SKIP LOCKED LIMIT 1`);
        const row = selected.rows[0];
        if (!row) { await client.query("COMMIT"); return null; }
        const leaseUntil = new Date(Date.now() + Math.max(leaseMs,5_000)).toISOString();
        const claimed = await client.query(`UPDATE operation_commands SET lease_owner=$2,lease_generation=lease_generation+1,
          lease_expires_at=$3,heartbeat_at=now(),updated_at=now() WHERE id=$1 RETURNING lease_generation`,[
          row.id,workerId,leaseUntil
        ]);
        await client.query("UPDATE jobs SET last_heartbeat_at=now(),updated_at=now() WHERE id=$1",[row.job_id]);
        await client.query("COMMIT");
        const config = jsonRecord(row.config);
        return {
          commandId:text(row.id),jobId:text(row.job_id),type:text(row.type),command:text(row.command) as OperationCommandName,
          args:stringList(row.args),nodes:stringList(config.nodes),profileName:text(config.profileName),attempt:Number(row.attempts || 0),
          maxAttempts:Number(row.max_attempts || 3),acceptanceDeadlineAt:row.acceptance_deadline_at ? new Date(row.acceptance_deadline_at as string | Date).toISOString() : "",
          leaseOwner:workerId,leaseGeneration:Number(claimed.rows[0]?.lease_generation || 0),recoveredFromStaleLease:false
        };
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    },

    async observeTarget(command: Pick<ClaimedOperation,"jobId" | "commandId" | "leaseOwner" | "leaseGeneration">, observation: TargetObservation) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const owned = await client.query(`SELECT id FROM operation_commands
          WHERE id=$1 AND job_id=$2 AND state='waiting_acceptance' AND lease_owner=$3
            AND lease_generation=$4 AND lease_expires_at>now()
          FOR UPDATE`,[command.commandId,command.jobId,command.leaseOwner,command.leaseGeneration]);
        if (!owned.rows[0]) {
          await client.query("COMMIT");
          return { ignored:true,reason:"lease_lost" as const };
        }
        const target = await client.query(`SELECT t.node_id,t.status,t.stage,t.message FROM job_targets t
          JOIN nodes n ON n.id=t.node_id WHERE t.job_id=$1 AND n.name=$2 FOR UPDATE OF t`,[command.jobId,observation.node]);
        const row = target.rows[0];
        if (!row) throw new Error(`任务目标 ${observation.node} 不存在。`);
        if (["completed","failed","skipped","cancelled"].includes(text(row.status))) {
          await client.query("COMMIT");
          return { ignored:true,reason:"terminal" as const };
        }
        const changed = text(row.status) !== observation.status || text(row.stage) !== observation.stage || text(row.message) !== observation.message;
        await client.query(`UPDATE job_targets SET status=$3,stage=$4,progress=$5,message=$6,last_observed_at=now(),
          finished_at=CASE WHEN $3 IN ('completed','failed','skipped','cancelled') THEN COALESCE(finished_at,now()) ELSE NULL END
          WHERE job_id=$1 AND node_id=$2`,[command.jobId,row.node_id,observation.status,observation.stage,Math.min(100,Math.max(0,observation.progress)),observation.message]);
        if (changed) await appendEvent(client,{
          jobId:command.jobId,nodeId:text(row.node_id),stream:observation.status === "failed" ? "stderr" : "system",
          eventType:observation.eventType,eventKey:`${command.jobId}:${observation.node}:${observation.status}:${observation.stage}`,
          message:observation.message,details:{ node:observation.node,stage:observation.stage,progress:observation.progress,...observation.details }
        });
        await client.query("COMMIT");
        return { ignored:false };
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    },

    async finishAcceptancePass(command: Pick<ClaimedOperation,"jobId" | "commandId" | "leaseOwner" | "leaseGeneration">, nextDelayMs = 30_000) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const owned = await client.query(`SELECT id FROM operation_commands
          WHERE id=$1 AND job_id=$2 AND state='waiting_acceptance' AND lease_owner=$3
            AND lease_generation=$4 AND lease_expires_at>now()
          FOR UPDATE`,[command.commandId,command.jobId,command.leaseOwner,command.leaseGeneration]);
        if (!owned.rows[0]) {
          await client.query("COMMIT");
          return { terminal:false,success:false,progress:0,fenced:true };
        }
        const result = await aggregateJob(client,command.jobId,{
          commandId:command.commandId,owner:command.leaseOwner,generation:command.leaseGeneration,nextDelayMs
        });
        await client.query("COMMIT");
        return result;
      } catch (error) { await client.query("ROLLBACK"); throw error; }
      finally { client.release(); }
    },

    async listEvents(jobId: string) {
      const result = await pool.query(`SELECT e.id,e.event_type,e.stream,e.message,e.details,e.created_at,n.name AS node
        FROM job_events e LEFT JOIN nodes n ON n.id=e.node_id WHERE e.job_id=$1 ORDER BY e.created_at,e.id`,[jobId]);
      return result.rows.map((row) => ({
        id:Number(row.id),type:text(row.event_type),stream:text(row.stream),node:text(row.node),message:text(row.message),
        details:jsonRecord(row.details),createdAt:new Date(row.created_at as string | Date).toISOString()
      }));
    }
  };
}

export type OperationRepository = ReturnType<typeof createOperationRepository>;

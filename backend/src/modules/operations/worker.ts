import { randomUUID } from "node:crypto";
import type { ClaimedOperation, OperationRepository, TargetObservation } from "./repository.js";
import { acceptanceShellCommand, parseDeploymentObservation, parseInstalledNodeIdentity, validateInstalledNodeIdentity } from "./acceptance.js";

type ConfluentWorkerAdapter = {
  executeOperation: (command: ClaimedOperation["command"], args: string[], timeout?: number) => Promise<string>;
  getDeploymentStatus: (target: string) => Promise<string>;
};

type WorkerOptions = {
  repository: OperationRepository;
  confluent: ConfluentWorkerAdapter;
  workerId?: string;
  leaseMs?: number;
  commandTimeoutMs?: number;
  acceptancePollMs?: number;
};

function reason(error: unknown) { return error instanceof Error ? error.message : "任务执行失败。"; }

export function createOperationWorker(options: WorkerOptions) {
  const workerId = options.workerId || `operation-worker-${process.pid}-${randomUUID().slice(0,8)}`;
  const leaseMs = Math.max(options.leaseMs || 60_000,5_000);
  const commandTimeoutMs = Math.max(options.commandTimeoutMs || 10 * 60_000,30_000);
  const acceptancePollMs = Math.max(options.acceptancePollMs || 30_000,5_000);

  async function withLeaseHeartbeat<T>(command: ClaimedOperation, task: () => Promise<T>) {
    let leaseLost = false;
    let heartbeatFailure = "";
    const pendingHeartbeats = new Set<Promise<void>>();
    const heartbeat = () => {
      if (pendingHeartbeats.size) return;
      const pending = options.repository.heartbeat(command,leaseMs)
        .then((owned) => { if (!owned) leaseLost = true; })
        .catch((error) => { heartbeatFailure = reason(error); });
      pendingHeartbeats.add(pending);
      void pending.finally(() => pendingHeartbeats.delete(pending));
    };
    const timer = setInterval(heartbeat,Math.max(1_000,Math.floor(leaseMs / 3)));
    timer.unref?.();
    try {
      const value = await task();
      await Promise.all([...pendingHeartbeats]);
      return { value,leaseLost,heartbeatFailure };
    } finally {
      clearInterval(timer);
      await Promise.all([...pendingHeartbeats]);
    }
  }

  async function dispatchOne() {
    const command = await options.repository.claimNext(workerId,leaseMs);
    if (!command) return false;
    try {
      const execution = await withLeaseHeartbeat(command,() => options.confluent.executeOperation(command.command,command.args,commandTimeoutMs));
      if (execution.leaseLost) throw new Error("任务执行期间 Worker 租约已失效，旧执行结果已被 fencing 丢弃。");
      if (execution.heartbeatFailure) console.warn(JSON.stringify({ event:"worker.heartbeat.warning",workerId,jobId:command.jobId,message:execution.heartbeatFailure }));
      const completed = await options.repository.completeDispatch(command,execution.value);
      if (!completed) console.warn(JSON.stringify({ event:"worker.result.fenced",workerId,jobId:command.jobId }));
    } catch (error) {
      await options.repository.retryOrFail(command,reason(error));
    }
    return true;
  }

  async function observationFor(command: ClaimedOperation, node: string): Promise<TargetObservation> {
    const expired = Boolean(command.acceptanceDeadlineAt) && Date.parse(command.acceptanceDeadlineAt) <= Date.now();
    let deploymentOutput = "";
    try {
      deploymentOutput = await options.confluent.getDeploymentStatus(node);
    } catch (error) {
      if (expired) return { node,status:"failed",stage:"acceptance_timeout",progress:0,eventType:"pxe.acceptance_timeout",message:`安装验收超时，最后一次状态读取失败：${reason(error)}` };
      return { node,status:"running",stage:"status_unavailable",progress:20,eventType:"pxe.status_unavailable",message:"暂时无法读取 Confluent 安装状态，稍后自动重试。" };
    }
    const deployment = parseDeploymentObservation(deploymentOutput);
    if (deployment.phase === "failed") {
      return { node,status:"failed",stage:"installation_failed",progress:0,eventType:"pxe.installation_failed",message:deployment.message,details:{ deploymentOutput:deploymentOutput.slice(0,4_000) } };
    }
    if (deployment.phase !== "verifying") {
      if (expired) return { node,status:"failed",stage:"acceptance_timeout",progress:deployment.progress,eventType:"pxe.acceptance_timeout",message:`安装在验收期限内未完成：${deployment.message}` };
      return { node,status:"running",stage:deployment.phase,progress:deployment.progress,eventType:`pxe.${deployment.phase}`,message:deployment.message };
    }
    try {
      const output = await options.confluent.executeOperation("nodeshell",[node,acceptanceShellCommand(node)],60_000);
      const identity = parseInstalledNodeIdentity(output);
      if (!identity) {
        if (expired) return { node,status:"failed",stage:"acceptance_failed",progress:90,eventType:"pxe.acceptance_failed",message:"安装器已完成，但节点没有返回可验证的系统身份。" };
        return { node,status:"running",stage:"verifying",progress:90,eventType:"pxe.acceptance_pending",message:"安装器已完成，等待节点管理通道返回系统身份。" };
      }
      const validation = validateInstalledNodeIdentity(node,command.profileName,identity);
      return validation.accepted
        ? { node,status:"completed",stage:"accepted",progress:100,eventType:"pxe.accepted",message:validation.message,details:{ identity,profileName:command.profileName } }
        : { node,status:"failed",stage:"acceptance_failed",progress:90,eventType:"pxe.acceptance_failed",message:validation.message,details:{ code:validation.code,identity,profileName:command.profileName } };
    } catch (error) {
      if (expired) return { node,status:"failed",stage:"acceptance_timeout",progress:90,eventType:"pxe.acceptance_timeout",message:`安装器已完成，但节点内验收超时：${reason(error)}` };
      return { node,status:"running",stage:"verifying",progress:90,eventType:"pxe.acceptance_pending",message:"安装器已完成，等待节点管理通道可用后继续验收。" };
    }
  }

  async function inspectAcceptanceOne() {
    const command = await options.repository.claimAcceptance(workerId,leaseMs);
    if (!command) return false;
    try {
      const inspection = await withLeaseHeartbeat(command,async () => {
        for (const node of command.nodes) {
          const result = await options.repository.observeTarget(command,await observationFor(command,node));
          if (result.ignored && result.reason === "lease_lost") throw new Error("安装验收租约已转交其他 Worker，停止写入迟到的节点结果。");
        }
      });
      if (inspection.leaseLost) throw new Error("安装验收期间 Worker 租约已失效，本轮结果将由新 Worker 继续汇总。");
      if (inspection.heartbeatFailure) console.warn(JSON.stringify({ event:"worker.heartbeat.warning",workerId,jobId:command.jobId,message:inspection.heartbeatFailure }));
      await options.repository.finishAcceptancePass(command,acceptancePollMs);
    } catch (error) {
      // 释放租约后可由当前或其他 Worker 继续检查，不把瞬时监控故障误判为装机失败。
      await options.repository.finishAcceptancePass(command,acceptancePollMs).catch(() => undefined);
      throw error;
    }
    return true;
  }

  return { workerId,dispatchOne,inspectAcceptanceOne };
}

export type OperationWorker = ReturnType<typeof createOperationWorker>;

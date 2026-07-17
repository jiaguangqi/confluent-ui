import { AppError } from "../../shared/errors.js";
import type { OperationRepository } from "./repository.js";

const targetPattern = /^[a-zA-Z0-9][a-zA-Z0-9_,.\[\]-]{0,126}$/;

const definitions = {
  power_on: { command: "nodepower", risk: "high", label: "批量开机", args: (value: OperationInput) => [value.target,"on"] },
  power_off: { command: "nodepower", risk: "critical", label: "批量关机", args: (value: OperationInput) => [value.target,"off"] },
  power_reset: { command: "nodepower", risk: "critical", label: "批量重启", args: (value: OperationInput) => [value.target,"reset"] },
  boot_pxe: { command: "nodeboot", risk: "high", label: "从 PXE 启动并重启", args: (value: OperationInput) => [value.target,"network"] },
  boot_disk: { command: "nodeboot", risk: "high", label: "恢复本地磁盘启动", args: (value: OperationInput) => [value.target,"default"] },
  run_command: { command: "nodeshell", risk: "critical", label: "批量执行命令", args: (value: OperationInput) => [value.target,value.commandText || ""] },
  run_script: { command: "nodeapply", risk: "critical", label: "批量执行脚本", args: (value: OperationInput) => ["-P",value.scriptPath || "",value.target] },
  reinstall_prepare: { command: "nodedeploy", risk: "critical", label: "准备 PXE 重装（手动启动）", args: (value: OperationInput) => ["-n","-p",value.target,value.profileName || ""] },
  reinstall: { command: "nodedeploy", risk: "critical", label: "BMC 自动重装系统", args: (value: OperationInput) => ["-n",value.target,value.profileName || ""] }
} as const;

type OperationAction = keyof typeof definitions;
type OperationInput = { action: OperationAction; target: string; commandText?: string; scriptPath?: string; profileName?: string; execute?: boolean; confirmText?: string; timeoutMs?: number; idempotencyKey?: string };
type Runner = { listNodes: (target: string) => Promise<string[]> };

function validate(input: OperationInput) {
  const definition = definitions[input.action];
  if (!definition) throw new AppError(422,"OPERATION_NOT_SUPPORTED","不支持的批量操作。");
  if (!targetPattern.test(input.target)) throw new AppError(422,"OPERATION_TARGET_INVALID","批量操作目标格式不正确。");
  if (input.action === "run_command") {
    if (!input.commandText?.trim()) throw new AppError(422,"OPERATION_COMMAND_REQUIRED","请输入需要执行的 Bash 命令。");
    if (input.commandText.length > 2000 || /\b(?:password|passwd|secret|token)\s*=/i.test(input.commandText)) throw new AppError(422,"OPERATION_COMMAND_UNSAFE","批量命令过长或疑似包含凭据，已阻止提交。");
  }
  if (input.action === "run_script" && !/^(?:pre|post|firstboot)\.d\/[a-zA-Z0-9_.-]{1,100}$/.test(input.scriptPath || "")) throw new AppError(422,"OPERATION_SCRIPT_INVALID","脚本路径必须是 Profile 下受控的 pre.d、post.d 或 firstboot.d 文件。");
  if (["reinstall","reinstall_prepare"].includes(input.action) && !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{1,126}$/.test(input.profileName || "")) throw new AppError(422,"OPERATION_PROFILE_REQUIRED","请选择有效的 Confluent Profile。");
  return definition;
}

export const operationActions = Object.entries(definitions).map(([value,definition]) => ({ value,label:definition.label,risk:definition.risk }));

export function createOperationService(input: {
  confluent: Runner;
  repository: OperationRepository;
  bmcReady: (nodes: string[]) => Promise<string[]>;
  ensureProfileCurrent?: (profileName: string) => Promise<unknown>;
}) {
  async function preview(value: OperationInput) {
    const definition = validate(value);
    const nodes = await input.confluent.listNodes(value.target);
    if (!nodes.length) throw new AppError(422,"OPERATION_TARGET_EMPTY","目标范围没有解析到任何真实 Confluent 节点。");
    if (["power_on","power_off","power_reset","boot_pxe","boot_disk","reinstall"].includes(value.action)) {
      const missing = await input.bmcReady(nodes);
      if (missing.length) throw new AppError(409,"BMC_NOT_READY",`以下节点尚未完整配置 IPMI 凭据：${missing.slice(0,20).join("、")}。`,{ nodes:missing });
    }
    const args = definition.args(value);
    return { action:value.action,label:definition.label,target:value.target,nodes,nodeCount:nodes.length,risk:definition.risk,confirmText:value.target,commandPreview:`${definition.command} ${args.join(" ")}`,command:definition.command,args };
  }
  return {
    preview,
    listEvents: (jobId: string) => input.repository.listEvents(jobId),
    async execute(value: OperationInput, actor: string) {
      const plan = await preview(value);
      if (value.execute !== true || value.confirmText !== plan.confirmText) return { executed:false,plan };
      if (["reinstall","reinstall_prepare"].includes(value.action)) {
        await input.ensureProfileCurrent?.(value.profileName || "");
      }
      if (!value.idempotencyKey || value.idempotencyKey.length > 200) throw new AppError(400,"IDEMPOTENCY_KEY_REQUIRED","批量操作缺少有效的幂等键，请刷新页面后重试。");
      const job = await input.repository.create({
        type:plan.action,name:plan.label,target:plan.target,risk:plan.risk,nodes:plan.nodes,
        command:plan.command,args:plan.args,profileName:value.profileName || "",idempotencyKey:value.idempotencyKey,
        createdBy:actor,acceptanceTimeoutMs:["reinstall","reinstall_prepare"].includes(value.action) ? 4 * 60 * 60 * 1000 : undefined
      });
      return { executed:true,job,plan };
    }
  };
}

export type OperationService = ReturnType<typeof createOperationService>;

import { AppError } from "../../shared/errors.js";
import type { NodeCreateInput } from "../resources/repository.js";

type ResourceRepository = {
  findNodeConflicts: (input: { name:string;plannedIp:string;pxeMac:string;bmcAddress:string }) => Promise<Array<{ field:string;value:string;existingNode:string }>>;
  createNode: (input: NodeCreateInput) => Promise<{ id:string;name:string }>;
  deleteNode: (id:string) => Promise<boolean>;
  setNodeSyncStatus:(id:string,status:"pending" | "synced" | "conflict" | "failed")=>Promise<boolean>;
  createMutation:(input:{ resourceId:string;action:"create" | "update";desiredState:unknown;previousState:unknown;createdBy:string })=>Promise<string>;
  updateMutation:(id:string,state:"started" | "database_applied" | "confluent_applied" | "completed" | "compensating" | "compensated" | "failed",error?:{ code?:string;message?:string })=>Promise<void>;
  markBmcCredentialConfigured: (id:string,input:{ method:"ipmi" | "redfish";privilege:"user" | "operator" | "administrator" }) => Promise<void>;
  listGroups: () => Promise<Array<{ id:string;name:string;description:string;memberExpression:string;source:string;syncStatus:string;members:string[] }>>;
  createGroup: (input: { name:string;description:string;memberExpression:string }) => Promise<unknown>;
};
type Confluent = {
  listNodes:(target?:string)=>Promise<string[]>;
  definePlannedNode: (input:{ name:string;groups:string[];ipAddress:string;pxeMac:string;bmcAddress:string;profileName:string;bootMode:"uefi" | "legacy" }) => Promise<unknown>;
  removePlannedNode:(name:string)=>Promise<unknown>;
  configureBmcCredentials: (input:{ node:string;address:string;method:"ipmi" | "redfish";privilege:"user" | "operator" | "administrator";username:string;password:string }) => Promise<unknown>;
};

function text(value: unknown) { return String(value ?? "").trim(); }
function normalizeMac(value: unknown) {
  const compact = text(value).toLowerCase().replace(/[^0-9a-f]/g,"");
  return compact.length === 12 ? compact.match(/.{2}/g)?.join(":") || text(value) : text(value).toLowerCase();
}
function groups(value: unknown) { return [...new Set((Array.isArray(value) ? value : text(value).split(",")).map(text).filter(Boolean))]; }

export type CreatePlannedNodeInput = {
  hostname:string;purpose:string;nodeGroups:string[];ipAddress:string;pxeMac:string;bmcAddress:string;bmcUser:string;bmcPassword:string;
  bmcMethod:"ipmi" | "redfish";bmcPrivilege:"user" | "operator" | "administrator";bootMode:"uefi" | "legacy";profileName:string;
};

function normalized(value: Record<string, unknown>): CreatePlannedNodeInput {
  const input: CreatePlannedNodeInput = {
    hostname:text(value.hostname),purpose:text(value.purpose),nodeGroups:groups(value.nodeGroups ?? value.nodeGroup),ipAddress:text(value.ipAddress),pxeMac:normalizeMac(value.pxeMac),
    bmcAddress:text(value.bmcAddress),bmcUser:text(value.bmcUser),bmcPassword:text(value.bmcPassword),
    bmcMethod:text(value.bmcMethod) === "redfish" ? "redfish" : "ipmi",bmcPrivilege:["user","operator","administrator"].includes(text(value.bmcPrivilege)) ? text(value.bmcPrivilege) as CreatePlannedNodeInput["bmcPrivilege"] : "operator",
    bootMode:text(value.bootMode).toLowerCase() === "legacy" ? "legacy" : "uefi",profileName:text(value.profileName || value.osProfile)
  };
  const errors:string[] = [];
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,62}$/.test(input.hostname)) errors.push("主机名格式不正确。");
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(input.ipAddress)) errors.push("业务 IP 地址格式不正确。");
  if (!/^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(input.pxeMac)) errors.push("PXE MAC 地址格式不正确。");
  if (!input.nodeGroups.length || input.nodeGroups.some((name) => !/^[a-z0-9]+$/.test(name))) errors.push("请至少选择一个有效节点组。");
  const bmcValues = [input.bmcAddress,input.bmcUser,input.bmcPassword];
  if (bmcValues.some(Boolean) && bmcValues.some((item) => !item)) errors.push("填写 IPMI 信息时，IPMI 地址、用户和密码必须完整。");
  if (errors.length) throw new AppError(422,"NODE_VALIDATION_FAILED",errors.join("；"),{ errors });
  return input;
}

function conflictMessage(conflict:{ field:string;value:string;existingNode:string }) {
  const label = conflict.field === "name" ? "主机名" : conflict.field === "plannedIp" ? "业务 IP" : conflict.field === "pxeMac" ? "PXE MAC" : "IPMI/BMC IP";
  return `${label} ${conflict.value} 已被 ${conflict.existingNode} 使用。`;
}

function reason(error:unknown) { return error instanceof Error ? error.message : "节点写入失败"; }

export function createWorkbenchService(input:{ resources:ResourceRepository;confluent:Confluent }) {
  return {
    normalize:normalized,
    async preflight(value:Record<string,unknown>) {
      const node = normalized(value);
      const availableGroups = new Set((await input.resources.listGroups()).map((item) => item.name));
      const missingGroups = node.nodeGroups.filter((name) => !availableGroups.has(name));
      const conflicts = await input.resources.findNodeConflicts({ name:node.hostname,plannedIp:node.ipAddress,pxeMac:node.pxeMac,bmcAddress:node.bmcAddress });
      if (!conflicts.some((item) => item.field === "name") && (await input.confluent.listNodes(node.hostname)).includes(node.hostname)) {
        conflicts.push({ field:"name",value:node.hostname,existingNode:`Confluent:${node.hostname}` });
      }
      return { node,missingGroups,conflicts:conflicts.map((item) => ({ ...item,message:conflictMessage(item) })) };
    },
    async create(value:Record<string,unknown>,actor="unknown") {
      const checked = await this.preflight(value);
      if (checked.missingGroups.length) throw new AppError(422,"RESOURCE_GROUPS_MISSING",`节点组不存在：${checked.missingGroups.join("、")}`,{ missingGroups:checked.missingGroups });
      if (checked.conflicts.length) throw new AppError(409,"CREATE_ONLY_CONFLICT","节点信息与已有数据冲突。",{ conflicts:checked.conflicts });
      const node = checked.node;
      const desired={ hostname:node.hostname,purpose:node.purpose,nodeGroups:node.nodeGroups,ipAddress:node.ipAddress,pxeMac:node.pxeMac,bmcAddress:node.bmcAddress,bmcMethod:node.bmcMethod,bmcPrivilege:node.bmcPrivilege,bootMode:node.bootMode,profileName:node.profileName,bmcCredentialProvided:Boolean(node.bmcUser && node.bmcPassword) };
      const mutationId=await input.resources.createMutation({ resourceId:node.hostname,action:"create",desiredState:desired,previousState:{},createdBy:actor });
      let created:{ id:string;name:string } | null=null;
      let confluentApplied=false;
      try {
        created=await input.resources.createNode({ name:node.hostname,purpose:node.purpose,groups:node.nodeGroups,plannedIp:node.ipAddress,pxeMac:node.pxeMac,bmcAddress:node.bmcAddress,osProfile:node.profileName,bootMode:node.bootMode,roleId:"" });
        await input.resources.updateMutation(mutationId,"database_applied");
        await input.confluent.definePlannedNode({ name:node.hostname,groups:node.nodeGroups,ipAddress:node.ipAddress,pxeMac:node.pxeMac,bmcAddress:node.bmcAddress,profileName:node.profileName,bootMode:node.bootMode });
        confluentApplied=true;
        await input.resources.updateMutation(mutationId,"confluent_applied");
        if (node.bmcAddress) {
          await input.confluent.configureBmcCredentials({ node:node.hostname,address:node.bmcAddress,method:node.bmcMethod,privilege:node.bmcPrivilege,username:node.bmcUser,password:node.bmcPassword });
          await input.resources.markBmcCredentialConfigured(created.id,{ method:node.bmcMethod,privilege:node.bmcPrivilege });
        }
        await input.resources.setNodeSyncStatus(created.id,"synced");
        await input.resources.updateMutation(mutationId,"completed");
        return created;
      } catch (error) {
        if (!created) {
          await input.resources.updateMutation(mutationId,"failed",{ code:"NODE_DATABASE_CREATE_FAILED",message:reason(error) });
          throw error;
        }
        await input.resources.updateMutation(mutationId,"compensating",{ code:"NODE_CREATE_FAILED",message:reason(error) });
        try {
          let exists=confluentApplied;
          if (!exists) {
            try { exists=(await input.confluent.listNodes(node.hostname)).includes(node.hostname); }
            catch { exists=true; }
          }
          if (exists) await input.confluent.removePlannedNode(node.hostname);
          await input.resources.deleteNode(created.id);
          await input.resources.updateMutation(mutationId,"compensated",{ code:"NODE_CREATE_COMPENSATED",message:reason(error) });
          throw new AppError(502,"NODE_CREATE_COMPENSATED","节点新增未完成，平台已撤销 PostgreSQL 与 Confluent 中的半成品。",{ node:node.hostname,reason:reason(error) });
        } catch (compensationError) {
          if (compensationError instanceof AppError) throw compensationError;
          await input.resources.setNodeSyncStatus(created.id,"failed");
          await input.resources.updateMutation(mutationId,"failed",{ code:"NODE_CREATE_RECOVERY_REQUIRED",message:reason(compensationError) });
          throw new AppError(503,"NODE_CREATE_RECOVERY_REQUIRED","节点新增发生半成功且自动补偿失败，已保留失败记录供人工恢复。",{ node:node.hostname,writeError:reason(error),compensationError:reason(compensationError) });
        }
      }
    }
  };
}

export type WorkbenchService = ReturnType<typeof createWorkbenchService>;

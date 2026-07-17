import { AppError } from "../../shared/errors.js";
import type { NodeCreateInput, NodePlanningInput } from "./repository.js";

type Planning = NodeCreateInput & { id:string;syncStatus:string };
type Repository = {
  getNodePlanning:(id:string)=>Promise<Planning | null>;
  updateNode:(id:string,input:NodePlanningInput)=>Promise<unknown | null>;
  setNodeSyncStatus:(id:string,status:"pending" | "synced" | "conflict" | "failed")=>Promise<boolean>;
  createMutation:(input:{ resourceId:string;action:"create" | "update";desiredState:unknown;previousState:unknown;createdBy:string })=>Promise<string>;
  updateMutation:(id:string,state:"started" | "database_applied" | "confluent_applied" | "completed" | "compensating" | "compensated" | "failed",error?:{ code?:string;message?:string })=>Promise<void>;
};
type Confluent = { updatePlannedNode:(input:{ name:string;groups:string[];ipAddress:string;pxeMac:string;bmcAddress:string;profileName:string;bootMode:"uefi" | "legacy" })=>Promise<unknown> };

function commandInput(value: Planning | (NodePlanningInput & { name:string })) {
  return { name:value.name,groups:value.groups,ipAddress:value.plannedIp,pxeMac:value.pxeMac,bmcAddress:value.bmcAddress,profileName:value.osProfile,bootMode:value.bootMode };
}
function reason(error:unknown) { return error instanceof Error ? error.message : "Confluent 写入失败"; }

export function createResourceConsistencyService(input:{ repository:Repository;confluent:Confluent }) {
  return {
    async updateNode(id:string,desired:NodePlanningInput,actor:string) {
      const previous=await input.repository.getNodePlanning(id);
      if (!previous) return null;
      const mutationId=await input.repository.createMutation({ resourceId:id,action:"update",desiredState:desired,previousState:previous,createdBy:actor });
      try {
        const updated=await input.repository.updateNode(id,desired);
        if (!updated) throw new Error("节点不存在");
        await input.repository.updateMutation(mutationId,"database_applied");
        await input.confluent.updatePlannedNode(commandInput({ ...desired,name:previous.name }));
        await input.repository.updateMutation(mutationId,"confluent_applied");
        await input.repository.setNodeSyncStatus(id,"synced");
        await input.repository.updateMutation(mutationId,"completed");
        return { id,syncStatus:"synced" };
      } catch (error) {
        await input.repository.updateMutation(mutationId,"compensating",{ code:"CONFLUENT_UPDATE_FAILED",message:reason(error) });
        try {
          await input.confluent.updatePlannedNode(commandInput(previous));
          await input.repository.updateNode(id,previous);
          await input.repository.setNodeSyncStatus(id,"synced");
          await input.repository.updateMutation(mutationId,"compensated",{ code:"CONFLUENT_UPDATE_COMPENSATED",message:reason(error) });
          throw new AppError(502,"CONFLUENT_UPDATE_COMPENSATED","Confluent 更新失败，平台已恢复修改前的节点规划。",{ node:previous.name,reason:reason(error) });
        } catch (compensationError) {
          if (compensationError instanceof AppError) throw compensationError;
          await input.repository.setNodeSyncStatus(id,"failed");
          await input.repository.updateMutation(mutationId,"failed",{ code:"CONSISTENCY_RECOVERY_REQUIRED",message:reason(compensationError) });
          throw new AppError(503,"CONSISTENCY_RECOVERY_REQUIRED","节点规划与 Confluent 可能不一致，已标记为同步失败，请查看审计并人工恢复。",{ node:previous.name,writeError:reason(error),compensationError:reason(compensationError) });
        }
      }
    }
  };
}

export type ResourceConsistencyService = ReturnType<typeof createResourceConsistencyService>;

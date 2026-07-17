import assert from "node:assert/strict";
import test from "node:test";
import { createResourceConsistencyService } from "../src/modules/resources/consistency-service.js";
import { createWorkbenchService } from "../src/modules/workbench/service.js";

const previous={ id:"node-1",name:"gpu01",purpose:"旧用途",groups:["gpu"],plannedIp:"192.0.2.10",pxeMac:"02:00:00:00:00:10",bmcAddress:"198.51.100.10",osProfile:"rhel-8.9",bootMode:"uefi" as const,roleId:"",syncStatus:"synced" };
const desired={ purpose:"新用途",groups:["gpu","hpc"],plannedIp:"192.0.2.11",pxeMac:"02:00:00:00:00:11",bmcAddress:"198.51.100.11",osProfile:"rocky-9.2",bootMode:"uefi" as const,roleId:"" };

test("节点编辑成功时 PostgreSQL 与 Confluent 同步完成", async () => {
  const states:string[]=[]; const writes:unknown[]=[];
  const service=createResourceConsistencyService({
    repository:{
      getNodePlanning:async () => previous,createMutation:async () => "mutation-1",
      updateNode:async (_id,input) => { writes.push(input); return input; },setNodeSyncStatus:async (_id,status) => { states.push(`sync:${status}`); return true; },
      updateMutation:async (_id,state) => { states.push(state); }
    },
    confluent:{ updatePlannedNode:async (input) => { writes.push(input); return {}; } }
  });
  assert.deepEqual(await service.updateNode("node-1",desired,"admin"),{ id:"node-1",syncStatus:"synced" });
  assert.deepEqual(states,["database_applied","confluent_applied","sync:synced","completed"]);
  assert.equal(writes.length,2);
});

test("Confluent 编辑失败时恢复修改前的数据库和 Confluent 状态", async () => {
  const states:string[]=[]; let confluentCalls=0; const databaseWrites:unknown[]=[];
  const service=createResourceConsistencyService({
    repository:{
      getNodePlanning:async () => previous,createMutation:async () => "mutation-1",
      updateNode:async (_id,input) => { databaseWrites.push(input); return input; },setNodeSyncStatus:async (_id,status) => { states.push(`sync:${status}`); return true; },
      updateMutation:async (_id,state) => { states.push(state); }
    },
    confluent:{ updatePlannedNode:async () => { confluentCalls+=1; if (confluentCalls === 1) throw new Error("write failed"); return {}; } }
  });
  await assert.rejects(() => service.updateNode("node-1",desired,"admin"),(error:unknown) => (error as { code?:string }).code === "CONFLUENT_UPDATE_COMPENSATED");
  assert.equal(databaseWrites.length,2);
  assert.equal((databaseWrites[1] as { plannedIp:string }).plannedIp,previous.plannedIp);
  assert.ok(states.includes("compensated"));
});

test("编辑补偿也失败时标记同步失败并要求人工恢复", async () => {
  const syncStates:string[]=[];
  const service=createResourceConsistencyService({
    repository:{
      getNodePlanning:async () => previous,createMutation:async () => "mutation-1",updateNode:async (_id,input) => input,
      setNodeSyncStatus:async (_id,status) => { syncStates.push(status); return true; },updateMutation:async () => undefined
    },
    confluent:{ updatePlannedNode:async () => { throw new Error("confluent unavailable"); } }
  });
  await assert.rejects(() => service.updateNode("node-1",desired,"admin"),(error:unknown) => (error as { code?:string }).code === "CONSISTENCY_RECOVERY_REQUIRED");
  assert.deepEqual(syncStates,["failed"]);
});

function plannedNode() {
  return { hostname:"gpu02",purpose:"GPU",nodeGroups:["gpu"],ipAddress:"192.0.2.12",pxeMac:"02:00:00:00:00:12",bmcAddress:"",bmcUser:"",bmcPassword:"",bmcMethod:"ipmi",bmcPrivilege:"operator",bootMode:"uefi",profileName:"rhel-8.9" };
}

test("新增节点写入 Confluent 失败时删除 PostgreSQL 半成品", async () => {
  let deleted=""; const mutationStates:string[]=[];
  const service=createWorkbenchService({
    resources:{
      listGroups:async () => [{ id:"group-1",name:"gpu",description:"",memberExpression:"",source:"local",syncStatus:"synced",members:[] }],
      findNodeConflicts:async () => [],createMutation:async () => "mutation-1",
      createNode:async () => ({ id:"node-2",name:"gpu02" }),deleteNode:async (id) => { deleted=id; return true; },
      setNodeSyncStatus:async () => true,updateMutation:async (_id,state) => { mutationStates.push(state); },markBmcCredentialConfigured:async () => undefined,
      createGroup:async () => ({})
    },
    confluent:{
      listNodes:async () => [],definePlannedNode:async () => { throw new Error("define failed"); },removePlannedNode:async () => ({}),configureBmcCredentials:async () => ({})
    }
  });
  await assert.rejects(() => service.create(plannedNode(),"admin"),(error:unknown) => (error as { code?:string }).code === "NODE_CREATE_COMPENSATED");
  assert.equal(deleted,"node-2");
  assert.ok(mutationStates.includes("compensated"));
});

test("新增节点补偿失败时保留失败状态供人工处理", async () => {
  let syncStatus=""; let listCalls=0;
  const service=createWorkbenchService({
    resources:{
      listGroups:async () => [{ id:"group-1",name:"gpu",description:"",memberExpression:"",source:"local",syncStatus:"synced",members:[] }],
      findNodeConflicts:async () => [],createMutation:async () => "mutation-1",createNode:async () => ({ id:"node-2",name:"gpu02" }),
      deleteNode:async () => { throw new Error("delete failed"); },setNodeSyncStatus:async (_id,status) => { syncStatus=status; return true; },
      updateMutation:async () => undefined,markBmcCredentialConfigured:async () => undefined,createGroup:async () => ({})
    },
    confluent:{
      listNodes:async () => { listCalls+=1; return listCalls === 1 ? [] : ["gpu02"]; },
      definePlannedNode:async () => { throw new Error("define failed"); },removePlannedNode:async () => { throw new Error("remove failed"); },configureBmcCredentials:async () => ({})
    }
  });
  await assert.rejects(() => service.create(plannedNode(),"admin"),(error:unknown) => (error as { code?:string }).code === "NODE_CREATE_RECOVERY_REQUIRED");
  assert.equal(syncStatus,"failed");
});

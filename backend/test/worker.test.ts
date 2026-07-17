import assert from "node:assert/strict";
import test from "node:test";
import type { ClaimedOperation, TargetObservation } from "../src/modules/operations/repository.js";
import { createOperationWorker } from "../src/modules/operations/worker.js";

function claimed(overrides: Partial<ClaimedOperation> = {}): ClaimedOperation {
  return {
    commandId:"command-1",jobId:"job-1",type:"power_on",command:"nodepower",args:["gpu01","on"],nodes:["gpu01"],
    profileName:"",attempt:1,maxAttempts:3,acceptanceDeadlineAt:"",leaseOwner:"worker-test",leaseGeneration:1,
    recoveredFromStaleLease:false,...overrides
  };
}

test("独立 Worker 只执行一次已领取命令并提交带 fencing 的结果", async () => {
  const command=claimed();
  let executeCount=0; let completed:ClaimedOperation | null=null; let retried=false;
  const worker=createOperationWorker({
    workerId:"worker-test",
    repository:{
      claimNext:async () => command,heartbeat:async () => true,
      completeDispatch:async (value) => { completed=value; return true; },
      retryOrFail:async () => { retried=true; return true; },claimAcceptance:async () => null
    } as never,
    confluent:{ executeOperation:async () => { executeCount+=1; return "ok"; },getDeploymentStatus:async () => "" }
  });
  assert.equal(await worker.dispatchOne(),true);
  assert.equal(executeCount,1);
  assert.equal(completed?.leaseGeneration,1);
  assert.equal(retried,false);
});

test("PXE 安装完成后仍须通过节点内身份验收", async () => {
  const command=claimed({ type:"reinstall",command:"nodedeploy",args:["-n","gpu01","rocky-9.2"],profileName:"rocky-9.2",acceptanceDeadlineAt:new Date(Date.now()+60_000).toISOString() });
  const observations:TargetObservation[]=[]; let finished=false;
  const worker=createOperationWorker({
    workerId:"worker-test",
    repository:{
      claimNext:async () => null,claimAcceptance:async () => command,heartbeat:async () => true,
      observeTarget:async (_claimed:ClaimedOperation,value:TargetObservation) => { observations.push(value); return { ignored:false }; },
      finishAcceptancePass:async () => { finished=true; return { terminal:true,success:true,progress:100 }; }
    } as never,
    confluent:{
      getDeploymentStatus:async () => "gpu01: completed: no errors",
      executeOperation:async (operation) => operation === "nodeshell"
        ? "__CONFLUENT_UI_ACCEPTANCE__ hostname=gpu01 id=rocky version=9.2"
        : "ok"
    }
  });
  assert.equal(await worker.inspectAcceptanceOne(),true);
  assert.equal(observations[0]?.status,"completed");
  assert.equal(observations[0]?.stage,"accepted");
  assert.equal(finished,true);
});

test("验收租约被其他 Worker 接管后丢弃迟到结果", async () => {
  const command=claimed({ type:"reinstall",command:"nodedeploy",profileName:"rhel-8.9",acceptanceDeadlineAt:new Date(Date.now()+60_000).toISOString() });
  let finishCalls=0;
  const worker=createOperationWorker({
    workerId:"worker-test",
    repository:{
      claimNext:async () => null,claimAcceptance:async () => command,heartbeat:async () => true,
      observeTarget:async () => ({ ignored:true,reason:"lease_lost" }),
      finishAcceptancePass:async () => { finishCalls+=1; return { terminal:false,success:false,progress:0,fenced:true }; }
    } as never,
    confluent:{
      getDeploymentStatus:async () => "gpu01: completed",
      executeOperation:async () => "__CONFLUENT_UI_ACCEPTANCE__ hostname=gpu01 id=rhel version=8.9"
    }
  });
  await assert.rejects(() => worker.inspectAcceptanceOne(),/租约已转交/);
  assert.equal(finishCalls,1);
});

test("安装尚未完成时仅记录进行中，不会误报成功", async () => {
  const command=claimed({ type:"reinstall",command:"nodedeploy",profileName:"rhel-8.9",acceptanceDeadlineAt:new Date(Date.now()+60_000).toISOString() });
  let observation:TargetObservation | null=null; let shellCalls=0;
  const worker=createOperationWorker({
    repository:{
      claimNext:async () => null,claimAcceptance:async () => command,heartbeat:async () => true,
      observeTarget:async (_claimed:ClaimedOperation,value:TargetObservation) => { observation=value; return { ignored:false }; },
      finishAcceptancePass:async () => ({ terminal:false,success:false,progress:60 })
    } as never,
    confluent:{ getDeploymentStatus:async () => "installing packages",executeOperation:async () => { shellCalls+=1; return ""; } }
  });
  await worker.inspectAcceptanceOne();
  assert.equal(observation?.status,"running");
  assert.equal(observation?.stage,"installing");
  assert.equal(shellCalls,0);
});

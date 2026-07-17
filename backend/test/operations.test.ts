import assert from "node:assert/strict";
import test from "node:test";
import { createOperationService } from "../src/modules/operations/service.js";
import { AppError } from "../src/shared/errors.js";

test("批量操作先解析真实节点并生成不执行的命令预览",async () => {
  const service=createOperationService({
    confluent:{ listNodes:async () => ["gpu01","gpu02"],executeOperation:async () => "ok" },
    repository:{ create:async () => ({ id:"job-1" }),finish:async () => undefined },
    bmcReady:async () => []
  });
  const plan=await service.preview({ action:"power_on",target:"gpu" });
  assert.deepEqual({ nodes:plan.nodes,commandPreview:plan.commandPreview,confirmText:plan.confirmText },{ nodes:["gpu01","gpu02"],commandPreview:"nodepower gpu on",confirmText:"gpu" });
});

test("缺少 BMC 凭据时阻止电源操作",async () => {
  const service=createOperationService({
    confluent:{ listNodes:async () => ["gpu01"],executeOperation:async () => "ok" },
    repository:{ create:async () => ({ id:"job-1" }),finish:async () => undefined },
    bmcReady:async () => ["gpu01"]
  });
  await assert.rejects(() => service.preview({ action:"power_reset",target:"gpu01" }),(error:unknown) => (error as { code?:string }).code === "BMC_NOT_READY");
});

test("确认文本匹配后只写入 PostgreSQL 持久化队列，不在 API 进程执行命令",async () => {
  let created:unknown=null; let executed:unknown=null; let ensuredProfile="";
  const service=createOperationService({
    confluent:{ listNodes:async () => ["gpu01"],executeOperation:async (command,args) => { executed={ command,args }; return "操作完成"; } },
    repository:{ create:async (value) => { created=value; return { id:"job-1",status:"queued",reused:false }; } } as never,
    bmcReady:async () => [],
    ensureProfileCurrent:async (profileName) => { ensuredProfile=profileName; }
  });
  const result=await service.execute({ action:"reinstall_prepare",target:"gpu01",profileName:"rhel-8.9",execute:true,confirmText:"gpu01",idempotencyKey:"request-001" },"admin");
  assert.equal(result.executed,true);
  assert.equal((created as { createdBy:string }).createdBy,"admin");
  assert.equal((created as { idempotencyKey:string }).idempotencyKey,"request-001");
  assert.equal(ensuredProfile,"rhel-8.9");
  assert.equal(executed,null);
});

test("部署 Profile 刷新失败时不会创建重装任务",async () => {
  let created=false;
  const service=createOperationService({
    confluent:{ listNodes:async () => ["gpu01"],executeOperation:async () => "ok" },
    repository:{ create:async () => { created=true; return { id:"job-1" }; },finish:async () => undefined },
    bmcReady:async () => [],
    ensureProfileCurrent:async () => { throw new AppError(502,"SCRIPT_POLICY_APPLY_FAILED","部署 Profile 刷新失败。"); }
  });
  await assert.rejects(() => service.execute({ action:"reinstall_prepare",target:"gpu01",profileName:"rhel-8.9",execute:true,confirmText:"gpu01" },"admin"));
  assert.equal(created,false);
});

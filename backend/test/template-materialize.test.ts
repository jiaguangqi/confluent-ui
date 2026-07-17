import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createTemplateMaterializeService, deploymentProfileName } from "../src/modules/catalog/materialize.js";

test("模板发布生成独立 Profile 名称且不复用基础 Profile", () => {
  const generated = deploymentProfileName("rhel-9-x86_64-default","GPU LVM 标准",3);
  assert.notEqual(generated,"rhel-9-x86_64-default");
  assert.match(generated,/rhel-9-x86_64-default-gpu-lvm-v3/);
  assert.ok(generated.length <= 72);
});

test("物化清单同时传递分区、软件包和安装器类型", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(),"template-materialize-"));
  const recorded: Array<Record<string,unknown>> = [];
  const service = createTemplateMaterializeService({
    manifestDirectory:root,
    repository:{
      async getMaterialization() { return { template:{ id:"tpl-1",name:"ubuntu-ai",version:2,profileName:"ubuntu-24.04-default",installerType:"autoinstall",timezone:"Asia/Shanghai",partitioning:"layout:\n  name: lvm",packages:["openssh-server"],services:["ssh"],syncFiles:["/etc/hosts"],customConfig:"" },scripts:[] }; },
      async recordMaterialization(_id,value) { recorded.push(value as unknown as Record<string,unknown>); }
    },
    agent:{ async execute() { return { success:true,profile:"ubuntu-24.04-default-ubuntu-ai-v2" }; } }
  });
  const preview = await service.preview("tpl-1");
  assert.equal(preview.sourceProfile,"ubuntu-24.04-default");
  assert.equal(preview.installerType,"autoinstall");
  assert.match(preview.partitioning,/layout:/);
  assert.equal(preview.packages[0],"openssh-server");
  await service.execute("tpl-1");
  assert.equal(recorded[0]?.status,"ready");
  assert.equal(recorded[0]?.deploymentProfileName,"ubuntu-24.04-default-ubuntu-ai-v2");
});

test("脚本策略变更后可批量刷新过期部署 Profile 并标记同步",async () => {
  const root = await mkdtemp(path.join(os.tmpdir(),"template-policy-refresh-"));
  const executed:string[]=[]; const syncStates:string[]=[];
  const service=createTemplateMaterializeService({
    manifestDirectory:root,
    repository:{
      async getMaterialization(id) { return { template:{ id,name:`template-${id}`,version:1,profileName:"rhel-9-default",installerType:"kickstart",timezone:"Asia/Shanghai",partitioning:"autopart",packages:[],services:[],syncFiles:[],customConfig:"" },scripts:[] }; },
      async recordMaterialization(id) { executed.push(id); },
      async listStaleTemplateIds() { return ["tpl-1","tpl-2"]; },
      async markScriptPolicySync(status) { syncStates.push(status); }
    },
    agent:{ async execute() { return { success:true }; } }
  });
  const result=await service.refreshStaleProfiles();
  assert.deepEqual(executed,["tpl-1","tpl-2"]);
  assert.deepEqual(result.refreshed,["tpl-1","tpl-2"]);
  assert.deepEqual(syncStates,["synced"]);
});

test("连续保存脚本策略时串行合并刷新请求",async () => {
  const root = await mkdtemp(path.join(os.tmpdir(),"template-policy-single-flight-"));
  let releaseFirst: (() => void) | undefined;
  let agentCalls=0;
  let stale=true;
  const firstAgentCall=new Promise<void>((resolve) => { releaseFirst=resolve; });
  const service=createTemplateMaterializeService({
    manifestDirectory:root,
    repository:{
      async getMaterialization() { return { template:{ id:"tpl-1",name:"gpu",version:1,profileName:"rhel-9-default",installerType:"kickstart",timezone:"Asia/Shanghai",partitioning:"autopart",packages:[],services:[],syncFiles:[],customConfig:"" },scripts:[] }; },
      async recordMaterialization() { stale=false; },
      async listStaleTemplateIds() { return stale ? ["tpl-1"] : []; }
    },
    agent:{ async execute() { agentCalls += 1; if (agentCalls === 1) await firstAgentCall; return { success:true }; } }
  });
  const first=service.refreshStaleProfiles();
  await new Promise((resolve) => setTimeout(resolve,0));
  const second=service.refreshStaleProfiles();
  releaseFirst?.();
  const [firstResult,secondResult]=await Promise.all([first,second]);
  assert.equal(agentCalls,2);
  assert.deepEqual(firstResult,secondResult);
  assert.deepEqual(firstResult.refreshed,["tpl-1"]);
});

test("重装前仅刷新状态过期的受管部署 Profile",async () => {
  const root = await mkdtemp(path.join(os.tmpdir(),"template-policy-ensure-"));
  let agentCalls=0;
  const service=createTemplateMaterializeService({
    manifestDirectory:root,
    repository:{
      async getMaterialization() { return { template:{ id:"tpl-1",name:"gpu",version:1,profileName:"rhel-9-default",installerType:"kickstart",timezone:"Asia/Shanghai",partitioning:"autopart",packages:[],services:[],syncFiles:[],customConfig:"" },scripts:[] }; },
      async recordMaterialization() { return undefined; },
      async findTemplateByDeploymentProfile() { return { id:"tpl-1",status:"stale" }; },
      async listStaleTemplateIds() { return []; }
    },
    agent:{ async execute() { agentCalls += 1; return { success:true }; } }
  });
  const result=await service.ensureProfileCurrent("rhel-9-default-gpu-v1");
  assert.equal(result.refreshed,true);
  assert.equal(agentCalls,1);
});

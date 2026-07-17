import assert from "node:assert/strict";
import test from "node:test";
import { effectivePolicyNodes, resolvePolicyScripts, type PolicyScript, type ScriptPolicyRule } from "../src/modules/catalog/script-policies.js";

const nodes = [
  { id:"n1",name:"cpu01",groups:["cpu","all"] },
  { id:"n2",name:"cpu02",groups:["cpu","all"] },
  { id:"n3",name:"gpu01",groups:["gpu","all"] }
];

function script(id: string,order = 100): PolicyScript {
  return { scriptId:id,versionId:`${id}-v1`,slug:id,language:"bash",stage:"post",sortOrder:order,content:`echo ${id}`,checksum:id };
}

function policy(input: Partial<ScriptPolicyRule> & Pick<ScriptPolicyRule,"id" | "name">): ScriptPolicyRule {
  return { scopeType:"group",priority:100,enabled:true,isDefault:false,groupNames:[],nodeNames:[],excludedNodeNames:[],scripts:[],...input };
}

test("没有特定策略时仅使用全局默认策略", () => {
  const result = resolvePolicyScripts(nodes,[policy({ id:"default",name:"全局默认",scopeType:"global",isDefault:true,scripts:[script("baseline")] })]);
  assert.equal(result.length,1);
  assert.equal(result[0]?.targetMode,"all");
  assert.deepEqual(result[0]?.nodes,[]);
});

test("节点命中特定策略后不再叠加全局默认策略", () => {
  const result = resolvePolicyScripts(nodes,[
    policy({ id:"default",name:"全局默认",scopeType:"global",isDefault:true,scripts:[script("baseline")] }),
    policy({ id:"gpu",name:"GPU 策略",groupNames:["gpu"],scripts:[script("cuda")] })
  ]);
  assert.deepEqual(result.find((item) => item.slug === "baseline")?.nodes,["cpu01","cpu02"]);
  assert.deepEqual(result.find((item) => item.slug === "cuda")?.nodes,["gpu01"]);
});

test("节点组继承支持显式节点排除和混合节点选择", () => {
  const selected = effectivePolicyNodes({ scopeType:"group",groupNames:["cpu"],nodeNames:["gpu01"],excludedNodeNames:["cpu02"] },nodes);
  assert.deepEqual(selected,["cpu01","gpu01"]);
});

test("多个特定策略命中时按优先级去重并采用更高优先级版本", () => {
  const older = script("tuning",100);
  const newer = { ...script("tuning",80),versionId:"tuning-v2",content:"echo v2" };
  const result = resolvePolicyScripts(nodes,[
    policy({ id:"cpu",name:"CPU 策略",groupNames:["cpu"],priority:100,scripts:[older] }),
    policy({ id:"node",name:"cpu01 特例",scopeType:"node",nodeNames:["cpu01"],priority:200,scripts:[newer] })
  ]);
  assert.deepEqual(result.find((item) => item.versionId === "tuning-v2")?.nodes,["cpu01"]);
  assert.deepEqual(result.find((item) => item.versionId === "tuning-v1")?.nodes,["cpu02"]);
});

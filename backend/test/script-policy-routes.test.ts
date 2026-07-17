import assert from "node:assert/strict";
import test from "node:test";
import { buildApp } from "../src/app.js";
import type { AppConfig } from "../src/config.js";
import { hashPassword } from "../src/modules/auth/password.js";
import { AppError } from "../src/shared/errors.js";

const config: AppConfig = {
  nodeEnv:"test",databaseUrl:"postgresql://test",sessionSecret:"script-policy-test-session-secret-123456",
  host:"127.0.0.1",port:4273,confluentBinDir:"/opt/confluent/bin",confluentUser:"",confluentPassphrase:"",
  privilegedAgentSocket:"/tmp/confluent-ui-test.sock",serviceConfigManifestDirectory:"/tmp/service-configs",
  materializeManifestDirectory:"/tmp/materialize",isoImportManifestDirectory:"/tmp/iso-imports",isoLibraryPath:"/tmp/iso",
  isoScanPaths:["/tmp/iso"],isoBrowserRoots:["/tmp"],scriptScanPaths:["/tmp/scripts"],
  confluentOsProfileDirectory:"/tmp/profiles",confluentPublicOsUrl:"https://127.0.0.1/profiles",legacyDatabasePath:"/tmp/platform.db"
};

function cookie(headers: Record<string,string | string[] | undefined>) {
  const value=headers["set-cookie"];
  return String(Array.isArray(value) ? value[0] : value || "").split(";",1)[0];
}

async function session(app: ReturnType<typeof buildApp>) {
  const login=await app.inject({ method:"POST",url:"/api/v2/auth/login",payload:{ account:"admin",password:"correct-password" } });
  return { cookie:cookie(login.headers),"x-csrf-token":login.json().data.csrfToken };
}

test("脚本策略接口保存混合节点组、节点和排除节点并触发后台应用",async () => {
  let received:unknown=null; let refreshCalls=0;
  const app=buildApp({
    config,adminUser:"admin",passwordHash:hashPassword("correct-password","test-salt"),
    catalogRepository:{
      createScriptPolicy:async (value) => { received=value; return { id:"policy-1",...value,syncStatus:"pending" }; }
    } as never,
    templateMaterializeService:{ refreshStaleProfiles:async () => { refreshCalls += 1; return { total:0,refreshed:[],failures:[] }; } } as never
  });
  const headers=await session(app);
  const response=await app.inject({ method:"POST",url:"/api/v2/platform/script-policies",headers,payload:{
    name:"GPU 节点安装策略",description:"GPU 节点基线",scopeType:"group",priority:200,enabled:true,
    groupNames:["gpu"],nodeNames:["login01"],excludedNodeNames:["gpu009"],
    scripts:[{ scriptId:"script-1",versionId:"version-1",sortOrder:100 }]
  } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(response.statusCode,201);
  assert.deepEqual((received as { groupNames:string[];nodeNames:string[];excludedNodeNames:string[] }).groupNames,["gpu"]);
  assert.deepEqual((received as { nodeNames:string[] }).nodeNames,["login01"]);
  assert.deepEqual((received as { excludedNodeNames:string[] }).excludedNodeNames,["gpu009"]);
  assert.equal(refreshCalls,1);
  await app.close();
});

test("脚本策略接口支持编辑且拒绝删除全局默认策略",async () => {
  let updatedName="";
  const app=buildApp({
    config,adminUser:"admin",passwordHash:hashPassword("correct-password","test-salt"),
    catalogRepository:{
      updateScriptPolicy:async (_id,value) => { updatedName=value.name; return { id:"policy-1",...value }; },
      deleteScriptPolicy:async () => { throw new AppError(409,"SCRIPT_POLICY_DEFAULT_DELETE_FORBIDDEN","全局默认策略不能删除，只能编辑其中的脚本。"); }
    } as never,
    templateMaterializeService:{ refreshStaleProfiles:async () => ({ total:0,refreshed:[],failures:[] }) } as never
  });
  const headers=await session(app);
  const updated=await app.inject({ method:"PUT",url:"/api/v2/platform/script-policies/policy-1",headers,payload:{
    name:"GPU 策略 v2",scopeType:"node",nodeNames:["gpu001"],scripts:[{ scriptId:"script-1",versionId:"version-1" }]
  } });
  assert.equal(updated.statusCode,200);
  assert.equal(updatedName,"GPU 策略 v2");
  const deleted=await app.inject({ method:"DELETE",url:"/api/v2/platform/script-policies/default",headers });
  assert.equal(deleted.statusCode,409);
  assert.equal(deleted.json().code,"SCRIPT_POLICY_DEFAULT_DELETE_FORBIDDEN");
  await app.close();
});

test("脚本策略参数不完整时返回中文校验错误",async () => {
  const app=buildApp({ config,adminUser:"admin",passwordHash:hashPassword("correct-password","test-salt"),catalogRepository:{ createScriptPolicy:async () => null } as never });
  const headers=await session(app);
  const response=await app.inject({ method:"POST",url:"/api/v2/platform/script-policies",headers,payload:{ name:"x",scopeType:"group",scripts:[] } });
  assert.equal(response.statusCode,422);
  assert.equal(response.json().code,"SCRIPT_POLICY_VALIDATION_FAILED");
  assert.match(response.json().message,/策略名称|至少选择/);
  await app.close();
});

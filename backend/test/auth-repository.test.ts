import assert from "node:assert/strict";
import test from "node:test";
import { createAuthRepository } from "../src/modules/auth/repository.js";

const disabledUser = {
  id:"00000000-0000-4000-8000-000000000123",
  username:"auditor",display_name:"审计员",status:"disabled",roles:["auditor"],
  created_at:"2026-07-16T00:00:00.000Z",updated_at:"2026-07-16T00:01:00.000Z"
};

function clientFor(mode: "create" | "update") {
  let released=false;
  return {
    get released() { return released; },
    release() { released=true; },
    async query(text: string) {
      if (text.startsWith("INSERT INTO users")) return { rows:[{ id:disabledUser.id }] };
      if (text.includes("SELECT username,status FROM users")) return { rows:[{ username:"auditor",status:"active" }] };
      if (text.includes("count(DISTINCT u.id)")) return { rows:[{ count:"1" }] };
      if (text.includes("SELECT id::text,slug FROM rbac_roles")) return { rows:[{ id:"role-1",slug:"auditor" }] };
      if (text.includes("WHERE u.id=$1 GROUP BY u.id")) return { rows:[disabledUser] };
      if (/^(BEGIN|COMMIT|ROLLBACK|DELETE FROM user_roles|INSERT INTO user_roles|UPDATE users)/.test(text)) return { rows:[] };
      throw new Error(`${mode} 测试收到未处理 SQL：${text}`);
    }
  };
}

test("RBAC 创建停用账号时返回管理视图而不是空认证主体",async () => {
  const client=clientFor("create");
  const repository=createAuthRepository({ connect:async () => client,query:async () => { throw new Error("不应调用池查询"); } } as never);
  const result=await repository.createUser({ username:"auditor",displayName:"审计员",password:"long-enough-password",status:"disabled",roles:["auditor"] });
  assert.deepEqual(result,{ id:disabledUser.id,username:"auditor",displayName:"审计员",status:"disabled",roles:["auditor"],createdAt:disabledUser.created_at,updatedAt:disabledUser.updated_at });
  assert.equal(client.released,true);
});

test("RBAC 停用现有账号后返回已更新记录而不是误报不存在",async () => {
  const client=clientFor("update");
  const repository=createAuthRepository({ connect:async () => client,query:async () => { throw new Error("不应调用池查询"); } } as never);
  const result=await repository.updateUser(disabledUser.id,{ username:"auditor",displayName:"审计员",status:"disabled",roles:["auditor"] });
  assert.equal(result?.status,"disabled");
  assert.equal(result?.id,disabledUser.id);
  assert.equal(client.released,true);
});

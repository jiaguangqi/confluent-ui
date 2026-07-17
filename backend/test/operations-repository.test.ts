import assert from "node:assert/strict";
import test from "node:test";
import { createOperationRepository } from "../src/modules/operations/repository.js";

type Row = Record<string, unknown>;

function transactionPool(respond: (sql: string, values: unknown[]) => { rows: Row[] }) {
  const statements: string[] = [];
  const calls: Array<{ sql:string;values:unknown[] }> = [];
  const client = {
    async query(sql: string, values: unknown[] = []) {
      const normalized = sql.replace(/\s+/g," ").trim();
      statements.push(normalized);
      calls.push({ sql:normalized,values });
      if (["BEGIN","COMMIT","ROLLBACK"].includes(normalized)) return { rows: [] };
      return respond(normalized,values);
    },
    release() {}
  };
  return {
    statements,calls,
    pool: {
      query: client.query,
      async connect() { return client; }
    }
  };
}

const operation = {
  type:"power_on",
  name:"启动节点",
  target:"gpu01",
  risk:"high" as const,
  nodes:["gpu01"],
  command:"nodepower" as const,
  args:["gpu01","on"],
  profileName:"",
  idempotencyKey:"request-001",
  createdBy:"admin"
};

test("同一幂等键和相同负载只复用原任务", async () => {
  const { pool,statements } = transactionPool((sql) => {
    if (sql.includes("FROM jobs WHERE created_by")) return { rows:[{
      id:"job-existing",status:"queued",type:operation.type,name:operation.name,
      target_expression:operation.target,risk_level:operation.risk,request_fingerprint:"",
      config:{ nodes:operation.nodes,command:operation.command,args:operation.args,profileName:"" }
    }] };
    return { rows:[] };
  });
  const repository=createOperationRepository(pool);
  const result=await repository.create(operation);
  assert.deepEqual(result,{ id:"job-existing",status:"queued",reused:true });
  assert.ok(statements.some((sql) => sql.startsWith("UPDATE jobs SET request_fingerprint=")));
  assert.equal(statements.at(-1),"COMMIT");
  assert.equal(statements.some((sql) => sql.startsWith("INSERT INTO operation_commands")),false);
});

test("同一幂等键用于不同负载时拒绝复用", async () => {
  const { pool,statements } = transactionPool((sql) => {
    if (sql.includes("FROM jobs WHERE created_by")) return { rows:[{
      id:"job-existing",status:"queued",type:operation.type,name:operation.name,
      target_expression:operation.target,risk_level:operation.risk,request_fingerprint:"",
      config:{ nodes:operation.nodes,command:operation.command,args:operation.args,profileName:"" }
    }] };
    return { rows:[] };
  });
  const repository=createOperationRepository(pool);
  await assert.rejects(
    () => repository.create({ ...operation,args:["gpu01","off"] }),
    (error: unknown) => {
      const value=error as { statusCode?:number;code?:string };
      assert.equal(value.statusCode,409);
      assert.equal(value.code,"IDEMPOTENCY_KEY_REUSED");
      return true;
    }
  );
  assert.equal(statements.at(-1),"ROLLBACK");
});

test("Worker 中断后的 PXE 重装不重放命令而转入只读验收", async () => {
  let selected=0;
  const { pool,statements,calls } = transactionPool((sql) => {
    if (sql.includes("FROM operation_commands c JOIN jobs j")) {
      selected+=1;
      return selected === 1 ? { rows:[{
        id:"command-1",job_id:"job-1",command:"nodedeploy",args:["-n","gpu01","rhel-8.9"],
        state:"running",attempts:1,max_attempts:3,lease_owner:"worker-old",lease_generation:1,
        type:"reinstall",config:{ nodes:["gpu01"],profileName:"rhel-8.9" },acceptance_deadline_at:new Date(Date.now()+60_000)
      }] } : { rows:[] };
    }
    return { rows:[] };
  });
  const repository=createOperationRepository(pool);
  assert.equal(await repository.claimNext("worker-new",30_000),null);
  assert.ok(statements.some((sql) => sql.includes("SET state='waiting_acceptance'")));
  assert.equal(statements.some((sql) => sql.includes("SET state='running',attempts=attempts+1")),false);
  assert.ok(calls.some((call) => call.values.includes("worker.reinstall_observation_recovery")));
});

test("过期的幂等电源任务可以由新 Worker 带新 fencing 代次恢复", async () => {
  const { pool } = transactionPool((sql) => {
    if (sql.includes("FROM operation_commands c JOIN jobs j")) return { rows:[{
      id:"command-1",job_id:"job-1",command:"nodepower",args:["gpu01","on"],
      state:"running",attempts:1,max_attempts:3,lease_owner:"worker-old",lease_generation:1,
      type:"power_on",config:{ nodes:["gpu01"],profileName:"" },acceptance_deadline_at:null
    }] };
    if (sql.includes("RETURNING attempts,max_attempts,lease_generation")) {
      return { rows:[{ attempts:2,max_attempts:3,lease_generation:2 }] };
    }
    return { rows:[] };
  });
  const repository=createOperationRepository(pool);
  const claimed=await repository.claimNext("worker-new",30_000);
  assert.equal(claimed?.recoveredFromStaleLease,true);
  assert.equal(claimed?.leaseOwner,"worker-new");
  assert.equal(claimed?.leaseGeneration,2);
  assert.equal(claimed?.attempt,2);
});

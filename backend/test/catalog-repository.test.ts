import assert from "node:assert/strict";
import test from "node:test";
import { createCatalogRepository } from "../src/modules/catalog/repository.js";

function transactionPool(respond: (sql: string, values: unknown[]) => { rows: Array<Record<string,unknown>> }) {
  const queries: string[] = [];
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const client = {
    async query(sql: string, values: unknown[] = []) {
      const normalized = sql.replace(/\s+/g," ").trim();
      queries.push(normalized);
      calls.push({ sql:normalized,values });
      if (["BEGIN","COMMIT","ROLLBACK"].includes(sql)) return { rows: [] };
      return respond(sql,values);
    },
    release() {}
  };
  return { queries,calls,pool: { query: client.query, async connect() { return client; } } };
}

test("被安装模板引用的系统镜像不能取消管理", async () => {
  const { pool } = transactionPool((sql) => {
    if (sql.includes("FROM os_images") && sql.includes("FOR UPDATE")) return { rows:[{ id:"img-1",name:"RHEL 8.9" }] };
    if (sql.includes("count(DISTINCT t.id)")) return { rows:[{ template_count:2 }] };
    return { rows:[] };
  });
  const repository = createCatalogRepository(pool);
  await assert.rejects(() => repository.deleteImage("img-1"),(error: unknown) => {
    const value = error as { code?: string; statusCode?: number; details?: { templateCount?: number } };
    assert.equal(value.statusCode,409);
    assert.equal(value.code,"IMAGE_IN_USE");
    assert.equal(value.details?.templateCount,2);
    return true;
  });
});

test("被部署任务引用的安装模板不能删除", async () => {
  const { pool } = transactionPool((sql) => {
    if (sql.includes("FROM install_templates") && sql.includes("FOR UPDATE")) return { rows:[{ id:"tpl-1",name:"GPU 标准模板" }] };
    if (sql.includes("FROM deployments d")) return { rows:[{ deployment_count:1 }] };
    if (sql.includes("FROM node_roles")) return { rows:[{ role_count:0 }] };
    return { rows:[] };
  });
  const repository = createCatalogRepository(pool);
  await assert.rejects(() => repository.deleteTemplate("tpl-1"),(error: unknown) => {
    const value = error as { code?: string; statusCode?: number; details?: { deploymentCount?: number } };
    assert.equal(value.statusCode,409);
    assert.equal(value.code,"INSTALL_TEMPLATE_IN_USE");
    assert.equal(value.details?.deploymentCount,1);
    return true;
  });
});

test("另存为模板会复制当前版本和模板级脚本绑定但保持草稿状态", async () => {
  const { pool,queries,calls } = transactionPool((sql) => {
    if (sql.includes("FROM install_templates t") && sql.includes("FOR UPDATE OF t")) return { rows:[{
      id:"tpl-1",cluster_id:"cluster-1",name:"GPU LVM 标准",description:"GPU 计算节点",current_version:3,
      image_id:"img-1",installer_type:"kickstart",timezone:"Asia/Shanghai",partitioning:"autopart --type=lvm",
      packages:["@core","numactl"],services:["sshd"],sync_files:["/etc/hosts"],kickstart_custom:"",custom_config:"",validation:{ checked:true }
    }] };
    if (sql.includes("SELECT id FROM install_templates") && sql.includes("name=$2")) return { rows:[] };
    if (sql.includes("INSERT INTO install_templates") && sql.includes("RETURNING id")) return { rows:[{ id:"tpl-copy" }] };
    if (sql.includes("SELECT t.id,t.name,t.status")) return { rows:[{
      id:"tpl-copy",name:"GPU LVM 标准-副本",status:"draft",current_version:1,image_id:"img-1",image_name:"RHEL 8.9",image_family:"rhel",
      profile_name:"rhel-9-x86_64-default",installer_type:"kickstart",timezone:"Asia/Shanghai",partitioning:"autopart --type=lvm",
      packages:["@core","numactl"],services:["sshd"],sync_files:["/etc/hosts"],custom_config:"",template_version_id:"version-copy",
      deployment_profile_name:"",materialization_status:"not_generated",materialized_at:null,materialization_error:"",deployment_count:0,role_count:0,
      created_at:new Date("2026-07-13T00:00:00Z"),updated_at:new Date("2026-07-13T00:00:00Z")
    }] };
    return { rows:[] };
  });
  const repository = createCatalogRepository(pool);
  const copied = await repository.cloneTemplate("tpl-1","GPU LVM 标准-副本");
  assert.equal(copied?.id,"tpl-copy");
  assert.equal(copied?.status,"draft");
  assert.equal(copied?.version,1);
  assert.equal(copied?.deploymentProfileName,"");
  assert.ok(queries.some((sql) => sql.includes("INSERT INTO install_template_versions")));
  assert.ok(queries.some((sql) => sql.includes("INSERT INTO script_bindings")));
  assert.ok(calls.some((call) => call.sql.includes("INSERT INTO install_templates") && call.values.includes("GPU LVM 标准-副本")));
});

test("另存为模板拒绝同集群重名", async () => {
  const { pool } = transactionPool((sql) => {
    if (sql.includes("FROM install_templates t") && sql.includes("FOR UPDATE OF t")) return { rows:[{ id:"tpl-1",cluster_id:"cluster-1" }] };
    if (sql.includes("SELECT id FROM install_templates") && sql.includes("name=$2")) return { rows:[{ id:"tpl-existing" }] };
    return { rows:[] };
  });
  const repository = createCatalogRepository(pool);
  await assert.rejects(() => repository.cloneTemplate("tpl-1","已有模板"),(error: unknown) => {
    const value = error as { code?: string; statusCode?: number };
    assert.equal(value.statusCode,409);
    assert.equal(value.code,"INSTALL_TEMPLATE_NAME_EXISTS");
    return true;
  });
});

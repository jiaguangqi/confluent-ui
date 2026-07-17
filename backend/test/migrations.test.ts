import assert from "node:assert/strict";
import test from "node:test";
import { readMigrationFiles, runMigrations, type MigrationClient, type MigrationPool } from "../src/db/migrate.js";

test("迁移文件按版本号排序", async () => {
  const migrations = await readMigrationFiles(new URL("../migrations/", import.meta.url));
  assert.equal(migrations[0]?.version, "001");
  assert.match(migrations[0]?.sql || "", /CREATE TABLE IF NOT EXISTS nodes/);
  assert.match(migrations[0]?.sql || "", /prevent_node_group_name_conflict/);
  const templateMigration = migrations.find((migration) => migration.version === "003");
  assert.match(templateMigration?.sql || "", /installer_type/);
  assert.match(templateMigration?.sql || "", /install_template_materializations/);
  assert.doesNotMatch(templateMigration?.sql || "", /UNIQUE\s*\(\s*image_id\s*\)/i);
  const catalogManagementMigration = migrations.find((migration) => migration.version === "004");
  assert.match(catalogManagementMigration?.sql || "", /ON DELETE RESTRICT/i);
  assert.match(catalogManagementMigration?.sql || "", /install_template_versions_image_id_fkey/);
  const scriptPolicyMigration = migrations.find((migration) => migration.version === "005");
  assert.match(scriptPolicyMigration?.sql || "", /CREATE TABLE IF NOT EXISTS script_policies/);
  assert.match(scriptPolicyMigration?.sql || "", /script_policy_targets/);
  assert.match(scriptPolicyMigration?.sql || "", /script_policy_scripts/);
  assert.match(scriptPolicyMigration?.sql || "", /script_policies_default_cluster_unique/);
  assert.match(scriptPolicyMigration?.sql || "", /全局默认安装策略/);
  const durableExecutionMigration = migrations.find((migration) => migration.version === "006");
  assert.match(durableExecutionMigration?.sql || "", /CREATE TABLE IF NOT EXISTS operation_commands/);
  assert.match(durableExecutionMigration?.sql || "", /lease_generation/);
  assert.match(durableExecutionMigration?.sql || "", /CREATE TABLE IF NOT EXISTS resource_mutations/);
  assert.match(durableExecutionMigration?.sql || "", /CREATE TABLE IF NOT EXISTS legacy_migration_runs/);
  assert.match(durableExecutionMigration?.sql || "", /rbac\.manage/);
});

test("每个待执行迁移都在独立事务中记录", async () => {
  const calls: string[] = [];
  const applied = new Set<string>();
  const client: MigrationClient = {
    async query(text: string, values: unknown[] = []) {
      calls.push(text.trim().split(/\s+/).slice(0, 3).join(" "));
      if (text.includes("SELECT version FROM schema_migrations")) {
        return { rows: [...applied].map((version) => ({ version })) };
      }
      if (text.includes("INSERT INTO schema_migrations")) applied.add(String(values[0]));
      return { rows: [] };
    },
    release() {}
  };
  const pool: MigrationPool = { async connect() { return client; } };
  const migrations = [{ version: "001", name: "initial", sql: "SELECT 1;" }];

  assert.deepEqual(await runMigrations(pool, migrations), { applied: ["001"], skipped: [] });
  assert.ok(calls.includes("BEGIN"));
  assert.ok(calls.includes("COMMIT"));
  assert.ok(calls.some((call) => call.startsWith("SELECT pg_advisory_lock")));
  assert.ok(calls.some((call) => call.startsWith("SELECT pg_advisory_unlock")));

  calls.length = 0;
  assert.deepEqual(await runMigrations(pool, migrations), { applied: [], skipped: ["001"] });
  assert.ok(!calls.includes("BEGIN"));
});

test("迁移失败时回滚且不记录版本", async () => {
  const calls: string[] = [];
  const client: MigrationClient = {
    async query(text: string) {
      calls.push(text);
      if (text === "BROKEN SQL") throw new Error("syntax error");
      return { rows: [] };
    },
    release() {}
  };
  const pool: MigrationPool = { async connect() { return client; } };
  await assert.rejects(
    () => runMigrations(pool, [{ version: "002", name: "broken", sql: "BROKEN SQL" }]),
    /002/
  );
  assert.ok(calls.includes("ROLLBACK"));
  assert.ok(!calls.some((call) => call.includes("INSERT INTO schema_migrations")));
});

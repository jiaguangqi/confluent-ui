import { readFile, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

export type Migration = { version: string; name: string; sql: string };

export type MigrationClient = {
  query: (text: string, values?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
  release: () => void;
};

export type MigrationPool = { connect: () => Promise<MigrationClient> };

export async function readMigrationFiles(directory: URL): Promise<Migration[]> {
  const path = fileURLToPath(directory);
  const entries = await readdir(path, { withFileTypes: true });
  const migrations: Migration[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const match = /^(\d+)_([a-z0-9_-]+)\.sql$/i.exec(entry.name);
    if (!match) continue;
    migrations.push({
      version: match[1],
      name: match[2],
      sql: await readFile(new URL(entry.name, directory), "utf8")
    });
  }
  return migrations.sort((left, right) => left.version.localeCompare(right.version, "en", { numeric: true }));
}

export async function runMigrations(pool: MigrationPool, supplied?: Migration[]) {
  const client = await pool.connect();
  const migrations = supplied || await readMigrationFiles(new URL("../../migrations/", import.meta.url));
  const result = { applied: [] as string[], skipped: [] as string[] };
  let lockAcquired = false;
  try {
    await client.query("SELECT pg_advisory_lock(hashtext('confluent-ui:migrations'))");
    lockAcquired = true;
    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      name text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    const rows = await client.query("SELECT version FROM schema_migrations ORDER BY version");
    const applied = new Set(rows.rows.map((row) => String(row.version)));
    for (const migration of migrations) {
      if (applied.has(migration.version)) {
        result.skipped.push(migration.version);
        continue;
      }
      await client.query("BEGIN");
      try {
        await client.query(migration.sql);
        await client.query(
          "INSERT INTO schema_migrations (version,name) VALUES ($1,$2)",
          [migration.version, migration.name]
        );
        await client.query("COMMIT");
        result.applied.push(migration.version);
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`迁移 ${migration.version} 执行失败：${error instanceof Error ? error.message : "未知错误"}`);
      }
    }
    return result;
  } finally {
    if (lockAcquired) {
      await client.query("SELECT pg_advisory_unlock(hashtext('confluent-ui:migrations'))");
    }
    client.release();
  }
}

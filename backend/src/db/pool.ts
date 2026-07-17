import pg, { type PoolConfig } from "pg";

const { Pool } = pg;

export type Queryable = {
  query: (text: string, values?: unknown[]) => Promise<{ rows: Array<Record<string, unknown>> }>;
};

export function buildPoolOptions(databaseUrl: string): PoolConfig {
  const parsed = new URL(databaseUrl);
  const local = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1";
  return {
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    ssl: local ? false : { rejectUnauthorized: true }
  };
}

export function createPool(databaseUrl: string) {
  return new Pool(buildPoolOptions(databaseUrl));
}

export async function verifyDatabase(pool: Queryable) {
  const result = await pool.query(
    "SELECT current_database() AS database, current_user AS user_name, version() AS version"
  );
  const row = result.rows[0] || {};
  return {
    database: String(row.database || ""),
    user: String(row.user_name || ""),
    version: String(row.version || "")
  };
}

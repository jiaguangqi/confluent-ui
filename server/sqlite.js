let DatabaseSync;
let sqliteDriver;

const forcedDriver = String(process.env.CONFLUENT_UI_SQLITE_DRIVER || "").trim();

if (forcedDriver === "better-sqlite3") {
  ({ default: DatabaseSync } = await import("better-sqlite3"));
  sqliteDriver = "better-sqlite3";
} else {
  try {
    ({ DatabaseSync } = await import("node:sqlite"));
    sqliteDriver = "node:sqlite";
  } catch (error) {
    if (forcedDriver === "node:sqlite") throw error;
    ({ default: DatabaseSync } = await import("better-sqlite3"));
    sqliteDriver = "better-sqlite3";
  }
}

export { DatabaseSync, sqliteDriver };

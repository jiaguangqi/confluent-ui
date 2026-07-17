import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

test("Node 20 可强制使用 better-sqlite3 兼容驱动", async (context) => {
  if (Number(process.versions.node.split(".")[0]) !== 20) {
    context.skip("仅在服务器 Node.js 20 运行原生回退驱动测试。");
    return;
  }
  process.env.CONFLUENT_UI_SQLITE_DRIVER = "better-sqlite3";
  const { DatabaseSync, sqliteDriver } = await import("./sqlite.js?driver-test");
  const directory = mkdtempSync(path.join(tmpdir(), "confluent-ui-sqlite-"));
  const database = new DatabaseSync(path.join(directory, "compat.db"));
  try {
    database.exec("CREATE TABLE checks (id INTEGER PRIMARY KEY, name TEXT NOT NULL)");
    database.prepare("INSERT INTO checks (name) VALUES (?)").run("ok");
    assert.equal(database.prepare("SELECT name FROM checks WHERE id=?").get(1).name, "ok");
    assert.equal(sqliteDriver, "better-sqlite3");
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
    delete process.env.CONFLUENT_UI_SQLITE_DRIVER;
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import { loadConfig, redactDatabaseUrl } from "../src/config.js";
import { buildPoolOptions, verifyDatabase } from "../src/db/pool.js";

test("数据库地址缺失时拒绝启动", () => {
  assert.throws(
    () => loadConfig({ NODE_ENV: "test", SESSION_SECRET: "test-secret-with-at-least-32-characters" }),
    /DATABASE_URL/
  );
});

test("生产环境拒绝过短的会话密钥", () => {
  assert.throws(
    () => loadConfig({
      NODE_ENV: "production",
      DATABASE_URL: "postgresql://confluent_ui:secret@127.0.0.1:5432/confluent_ui",
      SESSION_SECRET: "short"
    }),
    /SESSION_SECRET/
  );
});

test("数据库地址脱敏后不包含密码", () => {
  const value = redactDatabaseUrl("postgresql://confluent_ui:super-secret@127.0.0.1:5432/confluent_ui");
  assert.equal(value, "postgresql://confluent_ui:***@127.0.0.1:5432/confluent_ui");
  assert.doesNotMatch(value, /super-secret/);
});

test("有效配置只绑定指定监听地址", () => {
  const config = loadConfig({
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://confluent_ui:secret@127.0.0.1:5432/confluent_ui",
    SESSION_SECRET: "test-secret-with-at-least-32-characters",
    HOST: "127.0.0.1",
    PORT: "4273"
  });
  assert.equal(config.host, "127.0.0.1");
  assert.equal(config.port, 4273);
  assert.equal(config.databaseUrl, "postgresql://confluent_ui:secret@127.0.0.1:5432/confluent_ui");
  assert.equal(config.legacyDatabasePath, "/var/lib/confluent-ui/platform.db");
  assert.equal(config.confluentOsProfileDirectory, "/var/lib/confluent/public/os");
  assert.equal(config.confluentPublicOsUrl, "https://127.0.0.1/confluent-public/os");
});

test("Confluent 服务凭据进入专用配置字段", () => {
  const config = loadConfig({
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://confluent_ui:secret@127.0.0.1:5432/confluent_ui",
    SESSION_SECRET: "test-secret-with-at-least-32-characters",
    CONFLUENT_USER: "webui-service",
    CONFLUENT_PASSPHRASE: "service-passphrase"
  });
  assert.equal(config.confluentUser, "webui-service");
  assert.equal(config.confluentPassphrase, "service-passphrase");
});

test("本机 PostgreSQL 使用受限连接池且不强制 TLS", () => {
  const options = buildPoolOptions("postgresql://confluent_ui:secret@127.0.0.1:5432/confluent_ui");
  assert.equal(options.max, 10);
  assert.equal(options.ssl, false);
  assert.equal(options.connectionString, "postgresql://confluent_ui:secret@127.0.0.1:5432/confluent_ui");
});

test("数据库探测返回版本和当前数据库", async () => {
  const fakePool = {
    query: async () => ({ rows: [{ database: "confluent_ui", user_name: "confluent_ui", version: "PostgreSQL 16.14" }] })
  };
  assert.deepEqual(await verifyDatabase(fakePool), {
    database: "confluent_ui",
    user: "confluent_ui",
    version: "PostgreSQL 16.14"
  });
});

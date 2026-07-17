import assert from "node:assert/strict";
import test from "node:test";
import { parseDeploymentProfiles, parseLineList, parseNodePower } from "../src/adapters/confluent.js";
import { ConfluentAdapter } from "../src/adapters/confluent.js";

test("节点和节点组列表忽略空行并去重", () => {
  assert.deepEqual(parseLineList("node02\nnode01\nnode02\n\n"), ["node01", "node02"]);
});

test("osdeploy 输出分别解析 distribution 和 profile", () => {
  const result = parseDeploymentProfiles(`Distributions:
  rhel-9-x86_64

Profiles:
  rhel-9-x86_64-default
  legacy-rhel
  legacy-rocky`);
  assert.deepEqual(result.distributions, ["rhel-9-x86_64"]);
  assert.deepEqual(result.profiles, ["legacy-rhel", "legacy-rocky", "rhel-9-x86_64-default"]);
});

test("nodepower 状态映射为统一电源状态", () => {
  const result = parseNodePower("node01: on\nnode02: off\nnode03: timeout\n");
  assert.deepEqual(result, [
    { node: "node01", state: "on", detail: "on" },
    { node: "node02", state: "off", detail: "off" },
    { node: "node03", state: "unknown", detail: "timeout" }
  ]);
});

test("CLI 只接收专用 Confluent 凭据环境", async () => {
  let captured: Record<string, string> = {};
  const adapter = new ConfluentAdapter("/opt/confluent/bin", {
    user: "webui-service",
    passphrase: "service-passphrase",
    runner: async (_executable, _args, _timeout, environment) => {
      captured = environment || {};
      return { stdout: "node01", stderr: "", exitCode: 0, durationMs: 1 };
    }
  });
  assert.deepEqual(await adapter.listNodes(), ["node01"]);
  assert.equal(captured.CONFLUENT_USER, "webui-service");
  assert.equal(captured.CONFLUENT_PASSPHRASE, "service-passphrase");
});

test("IPMI 密码通过受保护属性标准输入写入而不进入命令参数", async () => {
  const commands: string[][] = [];
  const secrets: Array<{ args: string[]; value: string }> = [];
  const adapter = new ConfluentAdapter("/opt/confluent/bin", {
    runner: async (_executable, args) => { commands.push(args); return { stdout: "", stderr: "", exitCode: 0, durationMs: 1 }; },
    secretWriter: async (_executable, args, value) => { secrets.push({ args, value }); return { exitCode: 0 }; }
  });
  await adapter.configureBmcCredentials({ node: "gpu01", address: "203.0.113.110", method: "ipmi", privilege: "administrator", username: "ADMIN", password: "brand-password" });
  assert.equal(commands[0].includes("hardwaremanagement.manager=203.0.113.110"), true);
  assert.equal(JSON.stringify(commands).includes("brand-password"), false);
  assert.deepEqual(secrets, [
    { args: ["gpu01", "-p", "bmcuser"], value: "ADMIN" },
    { args: ["gpu01", "-p", "bmcpass"], value: "brand-password" }
  ]);
});

test("root 密码只通过 crypted.rootpassword 受保护属性写入", async () => {
  const secrets: Array<{ args: string[]; value: string }> = [];
  const adapter = new ConfluentAdapter("/opt/confluent/bin", {
    secretWriter: async (_executable, args, value) => { secrets.push({ args, value }); return { exitCode: 0 }; }
  });
  await adapter.configureRootPassword({ node: "gpu01", password: "root-secret-123" });
  assert.deepEqual(secrets, [{ args: ["gpu01", "-p", "crypted.rootpassword"], value: "root-secret-123" }]);
});

test("PXE root 密码写入 everything 全局节点组且状态不回显明文", async () => {
  const secrets: Array<{ executable: string; args: string[]; value: string }> = [];
  const adapter = new ConfluentAdapter("/opt/confluent/bin", {
    runner: async (_executable, args) => ({ stdout: `${args[0]}: crypted.rootpassword: ********\n`, stderr: "", exitCode: 0, durationMs: 1 }),
    secretWriter: async (executable, args, value) => { secrets.push({ executable, args, value }); return { exitCode: 0 }; }
  });
  assert.deepEqual(await adapter.getGlobalRootPasswordStatus(), { group: "everything", configured: true });
  assert.deepEqual(await adapter.configureGlobalRootPassword({ password: "cluster-root-123" }), { group: "everything", configured: true });
  assert.equal(secrets[0]?.executable, "/opt/confluent/bin/nodegroupattrib");
  assert.deepEqual(secrets[0]?.args, ["everything", "-p", "crypted.rootpassword"]);
  assert.equal(secrets[0]?.value, "cluster-root-123");
});

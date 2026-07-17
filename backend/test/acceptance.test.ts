import assert from "node:assert/strict";
import test from "node:test";
import {
  acceptanceShellCommand,
  parseDeploymentObservation,
  parseInstalledNodeIdentity,
  validateInstalledNodeIdentity
} from "../src/modules/operations/acceptance.js";

test("安装状态不会把 no errors 或 errors=0 误判为失败", () => {
  assert.equal(parseDeploymentObservation("deployment completed: no errors").phase,"verifying");
  assert.equal(parseDeploymentObservation("status: completed, errors=0").phase,"verifying");
  assert.equal(parseDeploymentObservation("completed with 0 errors").phase,"verifying");
  assert.equal(parseDeploymentObservation("deployment failed: disk error").phase,"failed");
});

test("安装状态区分等待启动、安装中和验收阶段", () => {
  assert.equal(parseDeploymentObservation("state: pending; waiting for PXE").phase,"waiting_boot");
  assert.equal(parseDeploymentObservation("installing packages").phase,"installing");
  assert.equal(parseDeploymentObservation("node: completed").phase,"verifying");
});

test("节点身份验收同时核对主机名、系统家族和版本", () => {
  const identity=parseInstalledNodeIdentity("__CONFLUENT_UI_ACCEPTANCE__ hostname=gpu01 id=rocky version=9.2");
  assert.ok(identity);
  assert.equal(validateInstalledNodeIdentity("gpu01","rocky-9.2-x86_64",identity).accepted,true);
  assert.equal(validateInstalledNodeIdentity("gpu02","rocky-9.2-x86_64",identity).code,"HOSTNAME_MISMATCH");
  assert.equal(validateInstalledNodeIdentity("gpu01","rhel-9.2-x86_64",identity).code,"OS_FAMILY_MISMATCH");
  assert.equal(validateInstalledNodeIdentity("gpu01","rocky-9.3-x86_64",identity).code,"OS_VERSION_MISMATCH");
});

test("验收命令只读取节点身份且不改变节点配置", () => {
  const command=acceptanceShellCommand("gpu01");
  assert.match(command,/hostname -s/);
  assert.match(command,/\/etc\/os-release/);
  assert.doesNotMatch(command,/\b(?:rm|sed\s+-i|systemctl|reboot|shutdown)\b/);
});

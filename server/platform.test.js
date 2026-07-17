import test from "node:test";
import assert from "node:assert/strict";
import {
  buildOperationPlan,
  normalizeNodeGroups,
  parseCsv,
  resolveScriptPolicy,
  validateNodeGroupName,
  validateInstallTemplate,
  validateNodePlan,
  validateScriptSource
} from "./platform.js";

test("节点组名只允许小写字母和数字", () => {
  for (const name of ["cpu", "bc01", "gpu2", "all"]) assert.equal(validateNodeGroupName(name).length, 0, name);
  for (const name of ["CPU", "gpu-node", "gpu node", " gpu", "gpu ", "gpu_1", "gpu+1", "节点组"]) {
    assert.ok(validateNodeGroupName(name).length > 0, name);
  }
  assert.deepEqual(normalizeNodeGroups("cpu,hpc,all,bc01"), ["cpu", "hpc", "all", "bc01"]);
  assert.deepEqual(normalizeNodeGroups(["gpu", "hpc", "gpu"]), ["gpu", "hpc"]);
});

test("节点规划以 PXE MAC 为身份绑定并拒绝明文凭据", () => {
  const result = validateNodePlan({
    hostname: "gpu001",
    ipAddress: "192.0.2.26",
    pxeMac: "02-00-00-00-01-01",
    bootMode: "uefi",
    rootPassword: "should-not-be-stored"
  });

  assert.equal(result.value.pxeMac, "02:00:00:00:01:01");
  assert.ok(result.errors.some((message) => message.includes("明文密码")));
});

test("脚本语法检查支持 Bash 和 Python 并识别高风险命令", () => {
  const bash = validateScriptSource({ language: "bash", content: "#!/bin/bash\nrm -rf /tmp/test\n" });
  const python = validateScriptSource({ language: "python", content: "print('ok')\n" });

  assert.ok(bash.warnings.some((message) => message.includes("删除")));
  assert.equal(python.errors.length, 0);
});

test("节点级排除可以覆盖节点组脚本分配", () => {
  const resolved = resolveScriptPolicy({
    node: "gpu001",
    groups: ["gpu", "compute"],
    assignments: [
      { id: 1, scopeType: "group", scopeName: "gpu", scriptId: 10, versionId: 100, mode: "include", sortOrder: 10, enabled: true },
      { id: 2, scopeType: "group", scopeName: "compute", scriptId: 20, versionId: 200, mode: "include", sortOrder: 20, enabled: true },
      { id: 3, scopeType: "node", scopeName: "gpu001", scriptId: 10, versionId: 100, mode: "exclude", sortOrder: 5, enabled: true }
    ]
  });

  assert.deepEqual(resolved.scripts.map((item) => item.scriptId), [20]);
  assert.equal(resolved.conflicts.length, 0);
});

test("安装模板必须包含 Profile、时区、分区和软件包", () => {
  const invalid = validateInstallTemplate({ name: "空模板" });
  assert.ok(invalid.errors.length >= 4);

  const valid = validateInstallTemplate({
    name: "标准模板",
    profileName: "rhel-9-x86_64-default",
    timezone: "Asia/Shanghai",
    partitioning: "autopart --type=lvm",
    packages: ["@core"]
  });
  assert.deepEqual(valid.errors, []);
});

test("批量操作计划只允许固定动作并要求目标预览", () => {
  const plan = buildOperationPlan({ action: "power_on", target: "gpu[001-004]", nodes: ["gpu001", "gpu002", "gpu003", "gpu004"] });
  assert.equal(plan.command, "nodepower");
  assert.deepEqual(plan.args, ["gpu[001-004]", "on"]);
  assert.equal(plan.confirmText, "gpu[001-004]");
  assert.equal(plan.risk, "high");

  const prepare = buildOperationPlan({ action: "reinstall_prepare", target: "compute001", profileName: "rhel-9-x86_64-default", nodes: ["compute001"] });
  assert.equal(prepare.command, "nodedeploy");
  assert.deepEqual(prepare.args, ["-n", "-p", "compute001", "rhel-9-x86_64-default"]);
  assert.equal(prepare.risk, "critical");

  assert.throws(() => buildOperationPlan({ action: "arbitrary", target: "all", nodes: [] }), /不支持/);
});

test("CSV 解析支持中文表头、引号和换行", () => {
  const rows = parseCsv('\ufeff主机名,用途,规划IP,PXE MAC\n"gpu001","GPU,计算",192.0.2.26,02:00:00:00:00:01\n');
  assert.deepEqual(rows, [{ 主机名: "gpu001", 用途: "GPU,计算", 规划IP: "192.0.2.26", "PXE MAC": "02:00:00:00:00:01" }]);
});

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { BUILTIN_BASELINES } from "../src/modules/catalog/builtin-baselines.js";

test("内置安装基线脚本语法正确且职责分离", () => {
  assert.deepEqual(BUILTIN_BASELINES.map((item) => item.slug), [
    "cluster-security-baseline",
    "confluent-ssh-trust-validation",
    "hpc-compute-tuning",
    "ai-compute-tuning"
  ]);

  for (const baseline of BUILTIN_BASELINES) {
    const checked = spawnSync("/bin/bash", ["-n"], { input: baseline.content, encoding: "utf8" });
    assert.equal(checked.status, 0, `${baseline.slug}: ${checked.stderr}`);
    assert.doesNotMatch(baseline.content, /BEGIN [A-Z ]*PRIVATE KEY/);
  }

  const security = BUILTIN_BASELINES.find((item) => item.slug === "cluster-security-baseline")!;
  assert.equal(security.stage, "post");
  assert.equal(security.defaultForTemplates, true);
  assert.match(security.content, /SELINUX=disabled/);
  assert.match(security.content, /systemctl disable firewalld\.service/);

  const ssh = BUILTIN_BASELINES.find((item) => item.slug === "confluent-ssh-trust-validation")!;
  assert.equal(ssh.defaultForTemplates, true);
  assert.match(ssh.content, /HostbasedAuthentication/);
  assert.match(ssh.content, /\/root\/\.shosts/);
  assert.doesNotMatch(ssh.content, /systemctl (?:reload|restart) ssh/);

  for (const slug of ["hpc-compute-tuning", "ai-compute-tuning"]) {
    const tuning = BUILTIN_BASELINES.find((item) => item.slug === slug)!;
    assert.equal(tuning.defaultForTemplates, false);
    assert.match(tuning.content, /tuned-adm profile/);
  }
});

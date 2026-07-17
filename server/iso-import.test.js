import assert from "node:assert/strict";
import test from "node:test";
import { parseOsdeployImportCheck } from "./iso-import.js";

test("osdeploy importcheck 退出码为 0 时仍保留 stderr 中的重复发行版错误", () => {
  const result = parseOsdeployImportCheck({
    status: 0,
    stdout: [
      "Detected target directory: /var/lib/confluent/distributions/rhel-8.9-x86_64",
      "Detected distribution name: rhel-8.9-x86_64",
      "Detected OS category: el8"
    ].join("\n"),
    stderr: "Error: /var/lib/confluent/distributions/rhel-8.9-x86_64 already exists\n"
  });

  assert.equal(result.ok, false);
  assert.equal(result.detectedDistribution, "rhel-8.9-x86_64");
  assert.deepEqual(result.errors, ["/var/lib/confluent/distributions/rhel-8.9-x86_64 already exists"]);
});

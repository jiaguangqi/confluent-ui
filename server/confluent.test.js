import test from "node:test";
import assert from "node:assert/strict";

import {
  buildDiscoveryAssignPlan,
  buildNodeWritePlan,
  buildProfileBaselineFiles,
  buildProfileUrlChecks,
  validateConfirmedAction
} from "./confluent.js";

const nodeInput = {
  nodeName: "vm-test-01",
  mac: "02:00:02:00:00:33",
  ip: "192.0.2.250",
  gateway: "192.0.2.254",
  profile: "rhel-9-x86_64-default",
  groups: ["vmware", "test"],
  netMethod: "static",
  hostname: "vm-test-01",
  ntpServers: "ntp.example.com",
  sshTrustNodes: "everything",
  bmcAddress: "198.51.100.20",
  bmcMethod: "redfish",
  hasRootPassword: true,
  hasBmcUser: true,
  hasBmcPassword: true
};

test("existing node updates attributes instead of calling nodedefine", () => {
  const created = buildNodeWritePlan(nodeInput, { exists: false });
  const updated = buildNodeWritePlan(nodeInput, { exists: true });
  assert.equal(created.command, "nodedefine");
  assert.equal(updated.command, "nodeattrib");
  assert.equal(updated.args[0], "vm-test-01");
  assert.ok(updated.args.includes("net.hwaddr=02:00:02:00:00:33"));
  assert.ok(updated.args.includes("deployment.useinsecureprotocols=firmware"));
  assert.ok(updated.args.includes("net.hostname=vm-test-01"));
  assert.ok(updated.args.includes("ntp.servers=ntp.example.com"));
  assert.ok(updated.args.includes("ssh.trustnodes=everything"));
  assert.ok(updated.args.includes("hardwaremanagement.manager=198.51.100.20"));
  assert.ok(updated.args.includes("hardwaremanagement.method=redfish"));
  assert.deepEqual(updated.secretAttributes, ["crypted.rootpassword", "bmcuser", "bmcpass"]);
  assert.doesNotMatch(updated.args.join(" "), /password|secret/i);
});

test("profile baseline adds idempotent hosts sync and firstboot logging", () => {
  const first = buildProfileBaselineFiles({
    syncfiles: "# existing\nMERGE:\n",
    firstbootCustom: "# custom\n"
  });
  const second = buildProfileBaselineFiles(first);
  assert.match(first.syncfiles, /\/etc\/hosts/);
  assert.match(first.firstbootCustom, /60-confluent-manager\.conf/);
  assert.match(first.firstbootCustom, /chronyc makestep/);
  assert.equal(second.syncfiles, first.syncfiles);
  assert.equal(second.firstbootCustom, first.firstbootCustom);
});

test("discovery assignment requires one stable selector", () => {
  const serialPlan = buildDiscoveryAssignPlan({ nodeName: "node01", serial: "SER123" });
  assert.deepEqual(serialPlan, { command: "nodediscover", args: ["assign", "-s", "SER123", "-n", "node01"] });
  assert.throws(() => buildDiscoveryAssignPlan({ nodeName: "node01" }), /序列号、UUID 或 MAC/);
  assert.throws(() => buildDiscoveryAssignPlan({ nodeName: "node01", serial: "SER", mac: "02:00:00:33:44:55" }), /只能选择一种/);
});

test("confirmed action matches the exact target", () => {
  assert.equal(validateConfirmedAction({ execute: true, confirmText: "node01" }, "node01"), true);
  assert.equal(validateConfirmedAction({ execute: true, confirmText: "NODE01" }, "node01"), false);
  assert.equal(validateConfirmedAction({ execute: false, confirmText: "node01" }, "node01"), false);
});

test("profile URL checks resolve iPXE variables and repository directives", () => {
  const urls = buildProfileUrlChecks({
    bootIpxe: "set base-url http://192.0.2.10/confluent-public/os/rhel\nkernel ${base-url}/images/vmlinuz inst.repo=https://repo.example/BaseOS\ninitrd ${base-url}/images/initrd.img",
    installConfig: "url --url=https://repo.example/BaseOS\nrepo --name=AppStream --baseurl=https://repo.example/AppStream"
  });
  assert.deepEqual(urls, [
    "http://192.0.2.10/confluent-public/os/rhel/images/vmlinuz",
    "https://repo.example/BaseOS",
    "http://192.0.2.10/confluent-public/os/rhel/images/initrd.img",
    "https://repo.example/AppStream"
  ]);
});

test("profile URL checks skip runtime shell variables", () => {
  const urls = buildProfileUrlChecks({
    bootIpxe: "#!ipxe\nimgfetch boot/kernel\nimgfetch boot/initramfs/distribution\nimgload kernel",
    installConfig: "curl https://$confluent_mgr/confluent-public/os/$confluent_profile/scripts/pre.sh\nurl --url=http://192.0.2.10/static/BaseOS"
  });
  assert.deepEqual(urls, ["http://192.0.2.10/static/BaseOS"]);
});

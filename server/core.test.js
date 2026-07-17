import test from "node:test";
import assert from "node:assert/strict";

import {
  createSessionToken,
  detectProfileRisks,
  parseCookies,
  parseDeploymentStatus,
  sanitizeOutput,
  validateCsrf,
  verifySessionToken
} from "./core.js";

test("signed session rejects tampering and expiry", () => {
  const secret = "a-secure-test-secret-with-enough-length";
  const token = createSessionToken({ user: "admin", role: "Administrator", csrf: "csrf-1" }, secret, {
    now: 1_000,
    ttlMs: 5_000
  });

  assert.equal(verifySessionToken(token, secret, { now: 2_000 })?.user, "admin");
  assert.equal(verifySessionToken(`${token}x`, secret, { now: 2_000 }), null);
  assert.equal(verifySessionToken(token, secret, { now: 7_000 }), null);
});

test("cookie parser and csrf validator require matching values", () => {
  assert.deepEqual(parseCookies("theme=dark; confluent_ui_session=abc%20123"), {
    theme: "dark",
    confluent_ui_session: "abc 123"
  });
  assert.equal(validateCsrf({ csrf: "token" }, "token"), true);
  assert.equal(validateCsrf({ csrf: "token" }, "other"), false);
});

test("sanitizeOutput redacts secret and password values", () => {
  const output = sanitizeOutput("node: secret.hardwaremanagementpassword: plain\npassword: leaked\nnode: net.ipv4_address: 203.0.113.10");
  assert.match(output, /secret\.hardwaremanagementpassword: \*{8}/);
  assert.match(output, /password: \*{8}/);
  assert.doesNotMatch(output, /plain|leaked/);
  assert.match(output, /203\.0\.113\.10/);
});

test("deployment status parser maps pending installing completed and missing profiles", () => {
  const rows = parseDeploymentStatus([
    "node01: pending: rhel-9-x86_64-default (node authentication armed)",
    "node02: installing: rhel-9-x86_64-default",
    "node03: completed: rhel-9-x86_64-default",
    "node04: No profile pending or applied"
  ].join("\n"));

  assert.deepEqual(rows.map(({ node, state, profile }) => ({ node, state, profile })), [
    { node: "node01", state: "pending", profile: "rhel-9-x86_64-default" },
    { node: "node02", state: "installing", profile: "rhel-9-x86_64-default" },
    { node: "node03", state: "completed", profile: "rhel-9-x86_64-default" },
    { node: "node04", state: "none", profile: "" }
  ]);
});

test("profile diagnostics reject hard-coded nodes and unreachable repositories", () => {
  const risks = detectProfileRisks({
    profileName: "legacy-rhel",
    bootIpxe: "set base-url http://192.0.2.10/os\nkernel vmlinuz ip=192.0.2.239::192.0.2.254:255.255.255.0::ens192:none",
    installConfig: "network --ip=192.0.2.239 --hostname=existing-node\nurl --url=http://repo.invalid/BaseOS",
    repositoryChecks: [{ url: "http://repo.invalid/BaseOS", ok: false, status: 404 }]
  });

  assert.equal(risks.ready, false);
  assert.ok(risks.errors.some((item) => item.code === "HARDCODED_NODE_NETWORK"));
  assert.ok(risks.errors.some((item) => item.code === "REPOSITORY_UNAVAILABLE"));
});

test("profile diagnostics accept standard Confluent imgfetch boot profiles", () => {
  const risks = detectProfileRisks({
    profileName: "rhel-9-x86_64-default",
    bootIpxe: "#!ipxe\nimgfetch boot/kernel quiet initrd=addons.cpio initrd=site.cpio initrd=distribution\nimgfetch boot/initramfs/distribution\nimgload kernel\nimgexec kernel",
    installConfig: "network --bootproto=static --device=link --activate\n%include /tmp/confluent-network",
    repositoryChecks: []
  });
  assert.equal(risks.ready, true);
  assert.deepEqual(risks.errors, []);
});

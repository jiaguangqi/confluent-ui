import assert from "node:assert/strict";
import { chmod, mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createProfileReadinessService } from "../src/modules/catalog/profile-readiness.js";

async function file(root: string, relative: string, content = "") {
  const target = path.join(root, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, content);
}

test("标准 Confluent Profile 被识别为可部署并使用默认 Kickstart", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "profile-ready-"));
  const profile = "rhel-9-x86_64-default";
  await file(root, `${profile}/profile.yaml`, "label: RHEL 8.9\n");
  await file(root, `${profile}/manifest.yaml`, "distdir: /opt/confluent/lib/osdeploy/el8/profiles/default\n");
  await chmod(path.join(root, profile, "manifest.yaml"), 0o000);
  await file(root, `${profile}/boot.ipxe`, "#!ipxe\nimgfetch boot/kernel initrd=distribution\nimgload kernel\nimgexec kernel\n");
  await file(root, `${profile}/kickstart`, "%include /tmp/partitioning\n");
  await file(root, `${profile}/partitioning`, "clearpart --all --initlabel\n");
  await file(root, `${profile}/packagelist`, "@^minimal-environment\n");

  const service = createProfileReadinessService({ profileRoot: root, fetcher: async () => new Response(null, { status: 200 }) });
  const [result] = await service.inspect([profile], true);

  assert.equal(result.ready, true);
  assert.equal(result.format, "confluent-native");
  assert.equal(result.installConfigSource, "confluent-default");
  assert.equal(result.errors.length, 0);
});

test("写死节点网络且安装源不可用的旧 Profile 被阻断", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "profile-blocked-"));
  const profile = "legacy-rocky";
  await file(root, `${profile}/profile.yaml`, "name: legacy-rocky\n");
  await file(root, `${profile}/boot.ipxe`, "#!ipxe\nset base-url http://manager/os/legacy-rocky\nset repo-url http://manager/site/rocky92\nkernel ${base-url}/vmlinuz inst.ks=${base-url}/cfg/rocky92.ks inst.repo=${repo-url} ip=192.0.2.238::192.0.2.254:255.255.255.0::eth0:none\ninitrd ${base-url}/initrd.img\nboot\n");
  await file(root, `${profile}/cfg/rocky92.ks`, "network --hostname=fixed-node\nurl --url=http://manager/site/rocky92/BaseOS\n");

  const service = createProfileReadinessService({
    profileRoot: root,
    fetcher: async (input) => new Response(null, { status: String(input).includes("BaseOS") ? 404 : 200 })
  });
  const [result] = await service.inspect([profile], true);

  assert.equal(result.ready, false);
  assert.equal(result.format, "legacy-custom");
  assert.equal(result.installConfigSource, "profile-custom");
  assert.ok(result.errors.some((item) => item.code === "HARDCODED_NODE_NETWORK"));
  assert.ok(result.errors.some((item) => item.code === "REPOSITORY_UNAVAILABLE"));
});

test("Ubuntu 原生 Profile 从 autoinstall user-data 识别安装配置", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "profile-ubuntu-"));
  const profile = "ubuntu-24.04-x86_64-default";
  await file(root, `${profile}/profile.yaml`, "label: Ubuntu 24.04\n");
  await file(root, `${profile}/boot.ipxe`, "#!ipxe\nkernel vmlinuz autoinstall\ninitrd initrd\nboot\n");
  await file(root, `${profile}/autoinstall/user-data`, "#cloud-config\nautoinstall:\n  version: 1\n  storage:\n    layout:\n      name: lvm\n");

  const service = createProfileReadinessService({ profileRoot: root, fetcher: async () => new Response(null, { status: 200 }) });
  const [result] = await service.inspect([profile], true);

  assert.equal(result.ready, true);
  assert.equal(result.installerType, "autoinstall");
  assert.equal(result.format, "confluent-native");
  assert.match(result.installConfigPath,/autoinstall\/user-data$/);
});

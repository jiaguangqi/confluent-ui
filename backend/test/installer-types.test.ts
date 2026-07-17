import assert from "node:assert/strict";
import test from "node:test";
import { installerPublisherReady, installerTypeForFamily, validateInstallerConfiguration } from "../src/modules/catalog/installer-types.js";
import { templateInput } from "../src/modules/catalog/routes.js";

test("系统家族映射到各自的无人值守安装器", () => {
  assert.equal(installerTypeForFamily("RHEL"), "kickstart");
  assert.equal(installerTypeForFamily("rocky"), "kickstart");
  assert.equal(installerTypeForFamily("ubuntu"), "autoinstall");
  assert.equal(installerTypeForFamily("sles"), "autoyast");
  assert.equal(installerTypeForFamily("debian"), "preseed");
  assert.equal(installerPublisherReady("kickstart"), true);
  assert.equal(installerPublisherReady("autoinstall"), true);
  assert.equal(installerPublisherReady("autoyast"), false);
});

test("Kickstart 与 Ubuntu Autoinstall 使用不同分区语法校验", () => {
  assert.deepEqual(validateInstallerConfiguration({ installerType:"kickstart",partitioning:"clearpart --all\nautopart",packages:["@core"],services:["sshd"],customConfig:"" }),[]);
  assert.deepEqual(validateInstallerConfiguration({ installerType:"autoinstall",partitioning:"layout:\n  name: lvm",packages:["openssh-server"],services:["ssh"],customConfig:"" }),[]);
  assert.match(validateInstallerConfiguration({ installerType:"autoinstall",partitioning:"clearpart --all",packages:["openssh-server"],services:[],customConfig:"" }).join("；"),/layout: 或 config:/);
});

test("安装模板拒绝敏感配置并保留明确的镜像外键", () => {
  const input = templateInput({ name:"ubuntu-ai",imageId:"00000000-0000-0000-0000-000000000001",installerType:"autoinstall",timezone:"Asia/Shanghai",partitioning:"layout:\n  name: lvm",packages:["openssh-server"],services:["ssh"],syncFiles:["/etc/hosts"],customConfig:"" });
  assert.equal(input.imageId,"00000000-0000-0000-0000-000000000001");
  assert.equal(input.installerType,"autoinstall");
  assert.throws(() => templateInput({ ...input,customConfig:"password: plaintext" }),/不能写入身份或明文密码|疑似包含凭据/);
});

import assert from "node:assert/strict";
import test from "node:test";
import { buildPxeDhcpServiceConfig, validatePxeDhcpConfig } from "./pxe-dhcp.js";

test("PXE DHCP 配置只忽略未选择的物理网卡并保留其他 service.cfg 段落", () => {
  const current = "[api]\nport=4005\n\n[netboot]\nignorenics=old0\n";
  const result = buildPxeDhcpServiceConfig(current, ["ens192"], ["ens192", "eno1"]);
  assert.match(result, /\[api\]\nport=4005/);
  assert.match(result, /\[netboot\]\nignorenics=eno1/);
  assert.doesNotMatch(result, /old0/);
});

test("PXE DHCP 配置拒绝不存在的网卡并规范化 DNS 与网关", () => {
  assert.throws(() => validatePxeDhcpConfig({ interfaces: ["eno9"], dnsServers: [], defaultGateway: "", enableLegacyPxe: true, initializeTftp: true }, ["ens192"]), /不存在或不可用于 PXE/);
  assert.deepEqual(validatePxeDhcpConfig({ interfaces: ["ens192"], dnsServers: ["192.0.2.10"], defaultGateway: "192.0.2.254", enableLegacyPxe: true, initializeTftp: true }, ["ens192"]), {
    interfaces: ["ens192"], dnsServers: ["192.0.2.10"], defaultGateway: "192.0.2.254", enableLegacyPxe: true, initializeTftp: true
  });
});

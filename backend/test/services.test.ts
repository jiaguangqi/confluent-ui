import assert from "node:assert/strict";
import test from "node:test";
import { evaluateServiceHealth, type ServiceProbeSnapshot } from "../src/modules/services/health.js";
import { parseChronyOffset, parseListeningPorts } from "../src/adapters/system-probe.js";

function healthySnapshot(overrides: Partial<ServiceProbeSnapshot> = {}): ServiceProbeSnapshot {
  return {
    units: {
      "confluent.service": "active",
      "tftp.socket": "active",
      "httpd.service": "active",
      "nginx.service": "inactive",
      "dnsmasq.service": "active",
      "named.service": "inactive",
      "chronyd.service": "active",
      "rsyslog.service": "active",
      "confluent-ui-postgresql.service": "active",
      "dhcpd.service": "inactive"
    },
    tcpPorts: [80, 443, 514, 4005, 5432],
    udpPorts: [53, 67, 69, 1900, 4011, 547],
    confluentApiOk: true,
    httpOk: true,
    dnsOk: true,
    postgresOk: true,
    ntpOffsetMs: 0.3,
    latencyMs: {},
    ...overrides
  };
}

test("PXE DHCP 由 Confluent 和 UDP 67 判断，不依赖 dhcpd", () => {
  const services = evaluateServiceHealth(healthySnapshot());
  const pxe = services.find((service) => service.key === "pxe-dhcp");
  assert.equal(pxe?.status, "healthy");
  assert.match(pxe?.summary || "", /Confluent/);
});

test("DNS 未启用时标记为可选异常而不是 PXE 阻断故障", () => {
  const snapshot = healthySnapshot({
    units: { ...healthySnapshot().units, "dnsmasq.service": "failed" },
    udpPorts: [67, 69],
    dnsOk: false
  });
  const dns = evaluateServiceHealth(snapshot).find((service) => service.key === "dns");
  assert.equal(dns?.status, "degraded");
  assert.match(dns?.summary || "", /PXE 可选/);
});

test("Confluent 进程存在但 API 不可达时返回 degraded", () => {
  const confluent = evaluateServiceHealth(healthySnapshot({ confluentApiOk: false }))
    .find((service) => service.key === "confluent");
  assert.equal(confluent?.status, "degraded");
});

test("NTP 偏移超过阈值时返回 degraded", () => {
  const ntp = evaluateServiceHealth(healthySnapshot({ ntpOffsetMs: 25 }))
    .find((service) => service.key === "ntp");
  assert.equal(ntp?.status, "degraded");
  assert.match(ntp?.summary || "", /偏移/);
});

test("服务返回固定顺序和统一状态集合", () => {
  const services = evaluateServiceHealth(healthySnapshot());
  assert.deepEqual(services.map((service) => service.key), [
    "confluent", "pxe-dhcp", "tftp", "http", "dns", "ntp", "rsyslog", "postgresql"
  ]);
  assert.ok(services.every((service) => ["healthy", "degraded", "failed", "unknown"].includes(service.status)));
  assert.equal(services.find((service) => service.key === "postgresql")?.controlMode, "protected");
});

test("监听端口解析区分 TCP 和 UDP", () => {
  const parsed = parseListeningPorts(`udp UNCONN 0 0 0.0.0.0:67 0.0.0.0:*\nudp UNCONN 0 0 *:69 *:*\ntcp LISTEN 0 50 127.0.0.1:4005 0.0.0.0:*\ntcp LISTEN 0 2048 127.0.0.1:5432 0.0.0.0:*`);
  assert.deepEqual(parsed.udp, [67, 69]);
  assert.deepEqual(parsed.tcp, [4005, 5432]);
});

test("Chrony 秒级偏移转换为毫秒", () => {
  assert.equal(parseChronyOffset("Last offset     : -0.000321 seconds"), -0.321);
  assert.equal(parseChronyOffset("506 Cannot talk to daemon"), null);
});

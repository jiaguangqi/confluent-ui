export type HealthStatus = "healthy" | "degraded" | "failed" | "unknown";

export type ServiceProbeSnapshot = {
  units: Record<string, string>;
  tcpPorts: number[];
  udpPorts: number[];
  confluentApiOk: boolean;
  httpOk: boolean;
  dnsOk: boolean;
  postgresOk: boolean;
  ntpOffsetMs: number | null;
  latencyMs: Partial<Record<string, number>>;
};

export type ServiceHealth = {
  key: string;
  name: string;
  status: HealthStatus;
  summary: string;
  latencyMs: number | null;
  evidence: { units: Record<string, string>; ports: number[] };
  dependencyLevel: "required" | "conditional" | "recommended" | "platform";
  controlMode: "independent" | "inherited" | "protected";
};

function active(snapshot: ServiceProbeSnapshot, unit: string) {
  return snapshot.units[unit] === "active";
}

function service(
  snapshot: ServiceProbeSnapshot,
  input: Omit<ServiceHealth, "latencyMs"> & { latencyKey?: string }
): ServiceHealth {
  const { latencyKey, ...rest } = input;
  return { ...rest, latencyMs: latencyKey ? snapshot.latencyMs[latencyKey] ?? null : null };
}

export function evaluateServiceHealth(snapshot: ServiceProbeSnapshot): ServiceHealth[] {
  const confluentActive = active(snapshot, "confluent.service");
  const confluentPort = snapshot.tcpPorts.includes(4005);
  const confluentStatus: HealthStatus = !confluentActive
    ? "failed"
    : confluentPort && snapshot.confluentApiOk ? "healthy" : "degraded";

  const pxeOk = confluentActive && snapshot.udpPorts.includes(67);
  const tftpOk = active(snapshot, "tftp.socket") && snapshot.udpPorts.includes(69);
  const httpUnit = active(snapshot, "httpd.service") || active(snapshot, "nginx.service");
  const distributionPorts = [80, 443].filter((port) => snapshot.tcpPorts.includes(port));
  const httpOk = httpUnit && distributionPorts.length > 0 && snapshot.httpOk;
  const dnsUnit = active(snapshot, "dnsmasq.service") || active(snapshot, "named.service");
  const dnsPort = snapshot.udpPorts.includes(53) || snapshot.tcpPorts.includes(53);
  const dnsOk = dnsUnit && dnsPort && snapshot.dnsOk;
  const ntpActive = active(snapshot, "chronyd.service");
  const ntpStatus: HealthStatus = !ntpActive
    ? "failed"
    : snapshot.ntpOffsetMs === null ? "degraded" : Math.abs(snapshot.ntpOffsetMs) <= 10 ? "healthy" : "degraded";
  const postgresActive = active(snapshot, "confluent-ui-postgresql.service");
  const postgresOk = postgresActive && snapshot.tcpPorts.includes(5432) && snapshot.postgresOk;

  return [
    service(snapshot, {
      key: "confluent", name: "Confluent", status: confluentStatus,
      summary: confluentStatus === "healthy" ? "核心服务与 API 正常" : confluentActive ? "核心进程正常，API 探测异常" : "Confluent 服务未运行",
      evidence: { units: { "confluent.service": snapshot.units["confluent.service"] || "unknown" }, ports: confluentPort ? [4005] : [] }, dependencyLevel: "required", controlMode: "independent", latencyKey: "confluent"
    }),
    service(snapshot, {
      key: "pxe-dhcp", name: "PXE DHCP", status: pxeOk ? "healthy" : "failed",
      summary: pxeOk ? "Confluent 正在响应 PXE DHCP" : "Confluent 未监听 PXE DHCP",
      evidence: { units: { "confluent.service": snapshot.units["confluent.service"] || "unknown" }, ports: pxeOk ? [67, ...snapshot.udpPorts.filter((port) => [1900, 4011, 547].includes(port))] : [] }, dependencyLevel: "conditional", controlMode: "inherited", latencyKey: "pxe-dhcp"
    }),
    service(snapshot, {
      key: "tftp", name: "TFTP", status: tftpOk ? "healthy" : "degraded",
      summary: tftpOk ? "Legacy PXE 分发正常" : "TFTP 不可用，HTTP Boot 不受影响",
      evidence: { units: { "tftp.socket": snapshot.units["tftp.socket"] || "unknown" }, ports: tftpOk ? [69] : [] }, dependencyLevel: "conditional", controlMode: "independent", latencyKey: "tftp"
    }),
    service(snapshot, {
      key: "http", name: "安装内容分发", status: httpOk ? "healthy" : "failed",
      summary: httpOk ? "HTTP/HTTPS 安装内容分发正常" : "安装内容无法通过 HTTP/HTTPS 访问",
      evidence: { units: { "httpd.service": snapshot.units["httpd.service"] || "unknown", "nginx.service": snapshot.units["nginx.service"] || "unknown" }, ports: distributionPorts }, dependencyLevel: "required", controlMode: "independent", latencyKey: "http"
    }),
    service(snapshot, {
      key: "dns", name: "DNS", status: dnsOk ? "healthy" : "degraded",
      summary: dnsOk ? "集群名称解析正常" : "本机 DNS 未启用（PXE 可选，集群运维推荐）",
      evidence: { units: { "dnsmasq.service": snapshot.units["dnsmasq.service"] || "unknown", "named.service": snapshot.units["named.service"] || "unknown" }, ports: dnsPort ? [53] : [] }, dependencyLevel: "recommended", controlMode: "independent", latencyKey: "dns"
    }),
    service(snapshot, {
      key: "ntp", name: "NTP", status: ntpStatus,
      summary: !ntpActive ? "Chrony 服务未运行" : snapshot.ntpOffsetMs === null ? "无法读取时间偏移" : `当前时间偏移 ${snapshot.ntpOffsetMs}ms`,
      evidence: { units: { "chronyd.service": snapshot.units["chronyd.service"] || "unknown" }, ports: [] }, dependencyLevel: "recommended", controlMode: "independent", latencyKey: "ntp"
    }),
    service(snapshot, {
      key: "rsyslog", name: "rsyslog", status: active(snapshot, "rsyslog.service") ? "healthy" : "degraded",
      summary: active(snapshot, "rsyslog.service") ? "集中日志服务正常" : "集中日志服务未运行",
      evidence: { units: { "rsyslog.service": snapshot.units["rsyslog.service"] || "unknown" }, ports: snapshot.tcpPorts.includes(514) ? [514] : [] }, dependencyLevel: "recommended", controlMode: "independent", latencyKey: "rsyslog"
    }),
    service(snapshot, {
      key: "postgresql", name: "PostgreSQL", status: postgresOk ? "healthy" : "failed",
      summary: postgresOk ? "平台数据库连接正常" : "平台数据库不可用",
      evidence: { units: { "confluent-ui-postgresql.service": snapshot.units["confluent-ui-postgresql.service"] || "unknown" }, ports: postgresOk ? [5432] : [] }, dependencyLevel: "platform", controlMode: "protected", latencyKey: "postgresql"
    })
  ];
}

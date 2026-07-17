import { spawn } from "node:child_process";
import { performance } from "node:perf_hooks";
import { verifyDatabase, type Queryable } from "../db/pool.js";
import { evaluateServiceHealth, type ServiceProbeSnapshot } from "../modules/services/health.js";

export type CommandResult = { stdout: string; stderr: string; exitCode: number; durationMs: number };

export async function runCommand(
  executable: string,
  args: string[],
  timeoutMs = 5_000,
  environment: Record<string, string> = {}
): Promise<CommandResult> {
  const started = performance.now();
  return await new Promise((resolve, reject) => {
    const child = spawn(executable, args, {
      stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: process.env.PATH || "/usr/bin:/bin", ...environment }
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (chunk) => { if (stdout.length < 256_000) stdout += String(chunk); });
    child.stderr.on("data", (chunk) => { if (stderr.length < 64_000) stderr += String(chunk); });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ stdout: stdout.trim(), stderr: stderr.trim(), exitCode: code ?? 1, durationMs: Math.round(performance.now() - started) });
    });
  });
}

export function parseListeningPorts(output: string) {
  const tcp = new Set<number>();
  const udp = new Set<number>();
  for (const line of output.split(/\r?\n/)) {
    const protocol = line.trim().split(/\s+/, 1)[0];
    const matches = [...line.matchAll(/:(\d+)\s/g)];
    const port = Number(matches[0]?.[1] || 0);
    if (!port) continue;
    if (protocol.startsWith("tcp")) tcp.add(port);
    if (protocol.startsWith("udp")) udp.add(port);
  }
  return { tcp: [...tcp].sort((a, b) => a - b), udp: [...udp].sort((a, b) => a - b) };
}

export function parseChronyOffset(output: string) {
  const match = output.match(/Last offset\s*:\s*([+-]?\d+(?:\.\d+)?)\s+seconds/i);
  return match ? Number((Number(match[1]) * 1000).toFixed(3)) : null;
}

async function probeUrl(url: string) {
  const started = performance.now();
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(4_000), redirect: "manual" });
    return { ok: response.status < 500, durationMs: Math.round(performance.now() - started) };
  } catch {
    return { ok: false, durationMs: Math.round(performance.now() - started) };
  }
}

async function probeInstallContent() {
  const started = performance.now();
  const profile = await runCommand("/usr/bin/find", ["/var/lib/confluent/public/os", "-mindepth", "2", "-maxdepth", "2", "-name", "profile.yaml", "-print", "-quit"], 3_000).catch(() => ({ stdout: "" }));
  const profileName = profile.stdout.split("/").at(-2) || "";
  const suffix = profileName ? `/os/${encodeURIComponent(profileName)}/profile.yaml` : "/";
  const https = await runCommand("/usr/bin/curl", ["-kfsS", "--max-time", "4", `https://127.0.0.1/confluent-public${suffix}`], 5_000).catch(() => ({ exitCode: 1 }));
  if (https.exitCode === 0) return { ok: true, durationMs: Math.round(performance.now() - started) };
  const http = await runCommand("/usr/bin/curl", ["-fsS", "--max-time", "4", `http://127.0.0.1/confluent-public${suffix}`], 5_000).catch(() => ({ exitCode: 1 }));
  return { ok: http.exitCode === 0, durationMs: Math.round(performance.now() - started) };
}

const units = [
  "confluent.service", "tftp.socket", "httpd.service", "nginx.service", "dnsmasq.service",
  "named.service", "chronyd.service", "rsyslog.service", "confluent-ui-postgresql.service", "dhcpd.service"
];

export async function collectServiceHealth(pool: Queryable) {
  const unitEntries = await Promise.all(units.map(async (unit) => {
    try {
      const result = await runCommand("/usr/bin/systemctl", ["is-active", unit], 3_000);
      return [unit, result.stdout || "unknown"] as const;
    } catch {
      return [unit, "unknown"] as const;
    }
  }));
  const unitsState = Object.fromEntries(unitEntries);
  const sockets = await runCommand("/usr/sbin/ss", ["-lnut"], 3_000).catch(() => ({ stdout: "", stderr: "", exitCode: 1, durationMs: 0 }));
  const ports = parseListeningPorts(sockets.stdout);
  const [confluent, http, dns, chrony, postgres] = await Promise.all([
    probeUrl("http://127.0.0.1:4005/version"),
    probeInstallContent(),
    runCommand("/usr/bin/getent", ["hosts", "localhost"], 3_000).catch(() => ({ stdout: "", stderr: "", exitCode: 1, durationMs: 0 })),
    runCommand("/usr/bin/chronyc", ["tracking"], 3_000).catch(() => ({ stdout: "", stderr: "", exitCode: 1, durationMs: 0 })),
    (async () => {
      const started = performance.now();
      try { await verifyDatabase(pool); return { ok: true, durationMs: Math.round(performance.now() - started) }; }
      catch { return { ok: false, durationMs: Math.round(performance.now() - started) }; }
    })()
  ]);
  const snapshot: ServiceProbeSnapshot = {
    units: unitsState,
    tcpPorts: ports.tcp,
    udpPorts: ports.udp,
    confluentApiOk: confluent.ok,
    httpOk: http.ok,
    dnsOk: dns.exitCode === 0,
    postgresOk: postgres.ok,
    ntpOffsetMs: parseChronyOffset(chrony.stdout),
    latencyMs: {
      confluent: confluent.durationMs,
      http: http.durationMs,
      dns: dns.durationMs,
      ntp: chrony.durationMs,
      postgresql: postgres.durationMs
    }
  };
  return evaluateServiceHealth(snapshot);
}

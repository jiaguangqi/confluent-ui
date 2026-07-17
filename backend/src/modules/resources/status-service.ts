import { runCommand } from "../../adapters/system-probe.js";

export type Reachability = "reachable" | "unreachable" | "unconfigured" | "unknown";
export type NodeRuntimeStatus = {
  nodeId: string;
  node: string;
  power: "on" | "off" | "unknown";
  osNetwork: Reachability;
  bmcNetwork: Reachability;
  checkedAt: string;
};

type StatusNode = { id: string; name: string; plannedIp: string; bmcAddress: string };
type Probe = (address: string) => Promise<boolean>;

async function defaultProbe(address: string) {
  const result = await runCommand("/usr/bin/ping", ["-c", "1", "-W", "1", address], 2_500).catch(() => null);
  return result?.exitCode === 0;
}

async function mapConcurrent<T, R>(values: T[], concurrency: number, mapper: (value: T) => Promise<R>) {
  const result = new Array<R>(values.length);
  let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    while (cursor < values.length) {
      const index = cursor++;
      result[index] = await mapper(values[index]);
    }
  }));
  return result;
}

export function createResourceStatusService(dependencies: {
  confluent: { listPower: (target?: string) => Promise<Array<{ node: string; state: "on" | "off" | "unknown" }>>; getDeploymentStatus?: (target?: string) => Promise<string> };
  repository: { listNodes: () => Promise<unknown[]>; updateRuntimeStates?: (states:Array<{ id:string;power:"on" | "off" | "unknown";lifecycle:"planned" | "installing" | "running" | "powered_off" | "maintenance" | "failed" }>) => Promise<void> };
  probe?: Probe;
  ttlMs?: number;
}) {
  const probe = dependencies.probe || defaultProbe;
  const ttlMs = dependencies.ttlMs ?? 30_000;
  let cache: { expiresAt: number; value: NodeRuntimeStatus[] } | null = null;
  return {
    async get(force = false) {
      if (!force && cache && cache.expiresAt > Date.now()) return cache.value;
      const nodes = await dependencies.repository.listNodes() as StatusNode[];
      const checkedAt = new Date().toISOString();
      const [powerRows, deploymentOutput, networkRows] = await Promise.all([
        dependencies.confluent.listPower("everything").catch(() => []),
        dependencies.confluent.getDeploymentStatus?.("everything").catch(() => "") || Promise.resolve(""),
        mapConcurrent(nodes, 64, async (node) => {
        const [osReachable, bmcReachable] = await Promise.all([
          node.plannedIp ? probe(node.plannedIp) : Promise.resolve(null),
          node.bmcAddress ? probe(node.bmcAddress) : Promise.resolve(null)
        ]);
        const osNetwork: Reachability = osReachable === null ? "unconfigured" : osReachable ? "reachable" : "unreachable";
        const bmcNetwork: Reachability = bmcReachable === null ? "unconfigured" : bmcReachable ? "reachable" : "unreachable";
        return {
          nodeId: node.id,
          node: node.name,
          osNetwork,
          bmcNetwork,
          checkedAt
        };
      })]);
      const power = new Map(powerRows.map((row) => [row.node, row.state]));
      const value = networkRows.map((row) => ({ ...row, power: power.get(row.node) || "unknown" } satisfies NodeRuntimeStatus));
      const deployment = new Map(String(deploymentOutput || "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
        const [node,...details] = line.split(":"); return [node.trim(),details.join(":").trim().toLowerCase()] as const;
      }));
      await dependencies.repository.updateRuntimeStates?.(value.map((row) => {
        const detail = deployment.get(row.node) || "";
        const lifecycle = /failed|error|exception/.test(detail) ? "failed"
          : /\binstalling\b/.test(detail) && !/completed/.test(detail) ? "installing"
          : /completed/.test(detail) && row.osNetwork === "reachable" ? "running"
          : row.power === "off" ? "powered_off"
          : row.osNetwork === "reachable" ? "running"
          : "planned";
        return { id:row.nodeId,power:row.power,lifecycle };
      }));
      cache = { expiresAt: Date.now() + ttlMs, value };
      return value;
    }
  };
}

export function createBmcCredentialService(dependencies: {
  confluent: { configureBmcCredentials: (input: { node: string; address: string; method: "ipmi" | "redfish"; privilege: "user" | "operator" | "administrator"; username: string; password: string }) => Promise<unknown> };
  repository: {
    getNodeCredentialTarget: (id: string) => Promise<{ id: string; name: string; bmcAddress: string } | null>;
    markBmcCredentialConfigured: (id: string, input: { method: "ipmi" | "redfish"; privilege: "user" | "operator" | "administrator" }) => Promise<void>;
  };
}) {
  return {
    async configure(id: string, input: { method: "ipmi" | "redfish"; privilege: "user" | "operator" | "administrator"; username: string; password: string }) {
      const node = await dependencies.repository.getNodeCredentialTarget(id);
      if (!node) return null;
      if (!node.bmcAddress) throw Object.assign(new Error("请先填写 BMC/IPMI IP。"), { code: "BMC_ADDRESS_REQUIRED" });
      await dependencies.confluent.configureBmcCredentials({ node: node.name, address: node.bmcAddress, ...input });
      await dependencies.repository.markBmcCredentialConfigured(id, { method: input.method, privilege: input.privilege });
      return { id, configured: true };
    }
  };
}

export function createRootCredentialService(dependencies: {
  confluent: { configureRootPassword: (input: { node: string; password: string }) => Promise<unknown> };
  repository: {
    getNodeCredentialTarget: (id: string) => Promise<{ id: string; name: string; bmcAddress: string } | null>;
    markRootCredentialConfigured: (id: string) => Promise<void>;
  };
}) {
  return {
    async configure(id: string, password: string) {
      const node = await dependencies.repository.getNodeCredentialTarget(id);
      if (!node) return null;
      await dependencies.confluent.configureRootPassword({ node: node.name, password });
      await dependencies.repository.markRootCredentialConfigured(id);
      return { id, configured: true };
    }
  };
}

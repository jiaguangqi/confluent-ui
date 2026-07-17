import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { AppError } from "../../shared/errors.js";

type Agent = { execute: <T>(payload: { action: "service-check" | "service-control" | "service-remediate" | "service-config"; target: string; operation?: "start" | "stop" | "restart" | "disable-dhcp-conflicts" }) => Promise<T> };
type ConfigVersion = { key: string; version: number; status: string; config: Record<string, unknown> };
type Store = {
  getVersion: (key: string, version: number) => Promise<ConfigVersion | null>;
  markApplied: (key: string, version: number, validation: Record<string, unknown>) => Promise<unknown | null>;
  markFailed: (key: string, version: number, validation: Record<string, unknown>) => Promise<unknown | null>;
};

export function createServiceManagementService(input: { agent: Agent; store: Store; manifestDirectory: string }) {
  return {
    check: (key: string) => input.agent.execute({ action: "service-check", target: key }),
    control: (key: string, operation: "start" | "stop" | "restart") => input.agent.execute({ action: "service-control", target: key, operation }),
    remediate: (key: string, operation: "disable-dhcp-conflicts") => input.agent.execute({ action: "service-remediate", target: key, operation }),
    async apply(key: string, version: number) {
      const selected = await input.store.getVersion(key, version);
      if (!selected) throw new AppError(404, "SERVICE_CONFIG_VERSION_NOT_FOUND", "服务配置版本不存在。");
      if (selected.status === "applied") return selected;
      const manifestId = randomUUID();
      const finalPath = path.join(input.manifestDirectory, `${manifestId}.json`);
      const temporaryPath = `${finalPath}.${process.pid}.tmp`;
      await mkdir(input.manifestDirectory, { recursive: true, mode: 0o700 });
      await writeFile(temporaryPath, JSON.stringify({ key, version, config: selected.config }), { mode: 0o600, flag: "wx" });
      await rename(temporaryPath, finalPath);
      try {
        const result = await input.agent.execute<Record<string, unknown>>({ action: "service-config", target: manifestId });
        const applied = await input.store.markApplied(key, version, { appliedByAgent: true, result });
        if (!applied) throw new AppError(404, "SERVICE_CONFIG_VERSION_NOT_FOUND", "服务配置版本不存在。");
        return applied;
      } catch (error) {
        await input.store.markFailed(key, version, { appliedByAgent: false, message: error instanceof Error ? error.message : "应用失败" }).catch(() => undefined);
        throw error;
      } finally {
        await rm(finalPath, { force: true }).catch(() => undefined);
        await rm(temporaryPath, { force: true }).catch(() => undefined);
      }
    }
  };
}

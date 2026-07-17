import { runCommand } from "./system-probe.js";
import type { DiskUsage } from "../modules/dashboard/service.js";

export function parseDiskUsage(output: string): DiskUsage {
  const line = output.split(/\r?\n/).map((item) => item.trim()).filter(Boolean).at(-1) || "";
  const [total, used, available, percent, mount = "/"] = line.split(/\s+/);
  return {
    mount,
    totalBytes: Number(total || 0),
    usedBytes: Number(used || 0),
    availableBytes: Number(available || 0),
    usedPercent: Number(String(percent || "0").replace("%", ""))
  };
}

export async function getSystemDiskUsage() {
  const result = await runCommand("/usr/bin/df", ["-B1", "--output=size,used,avail,pcent,target", "/"], 3_000);
  if (result.exitCode !== 0) throw new Error("无法读取系统盘使用情况。");
  return parseDiskUsage(result.stdout);
}

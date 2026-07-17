import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

export type SystemSoftwareRepository = {
  id: string;
  name: string;
  type: "yum" | "apt";
  upstreamUrl: string;
  localPath: string;
  publishUrl: string;
  syncSchedule: string;
  enabled: true;
  status: "ready" | "failed";
  lastSyncedAt: string;
  updatedAt: string;
  origin: "confluent";
  readOnly: true;
  profileName: string;
  variant: string;
  configFileName: string;
  generator: string;
};

type Options = { profileRoot: string; publicBaseUrl: string };

function sections(source: string) {
  const result: Array<{ name: string; values: Record<string, string> }> = [];
  let current: { name: string; values: Record<string, string> } | null = null;
  for (const rawLine of source.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const heading = line.match(/^\[([^\]]+)\]$/);
    if (heading) {
      current = { name: heading[1], values: {} };
      result.push(current);
      continue;
    }
    const separator = line.indexOf("=");
    if (!current || separator < 1) continue;
    current.values[line.slice(0, separator).trim().toLowerCase()] = line.slice(separator + 1).trim();
  }
  return result;
}

async function metadata(file: string) {
  try {
    const value = await stat(file);
    return { exists: value.isFile(), updatedAt: value.mtime.toISOString() };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { exists: false, updatedAt: "" };
    throw error;
  }
}

async function directories(root: string) {
  try {
    return (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

function safeRepositoryPath(distribution: string, relative: string) {
  const resolved = path.resolve(distribution, relative.replace(/^\.?\//, ""));
  const prefix = `${path.resolve(distribution)}${path.sep}`;
  if (!resolved.startsWith(prefix)) return null;
  return resolved;
}

export function createSystemRepositoryDiscovery(options: Options) {
  const publicBaseUrl = options.publicBaseUrl.replace(/\/+$/, "");
  return {
    async list(): Promise<SystemSoftwareRepository[]> {
      const profiles = await directories(options.profileRoot);
      const repositories: SystemSoftwareRepository[] = [];
      for (const profileName of profiles) {
        const distribution = path.join(options.profileRoot, profileName, "distribution");
        const treeInfo = path.join(distribution, ".treeinfo");
        try {
          const content = await readFile(treeInfo, "utf8");
          for (const section of sections(content).filter((item) => item.name.startsWith("variant-"))) {
            const variant = section.values.name || section.name.slice("variant-".length);
            const relative = section.values.repository || "";
            const localPath = relative ? safeRepositoryPath(distribution, relative) : null;
            if (!localPath) continue;
            const repomd = await metadata(path.join(localPath, "repodata", "repomd.xml"));
            const slug = variant.toLowerCase().replace(/[^a-z0-9]+/g, "-");
            repositories.push({
              id: `confluent:${profileName}:${slug}`,
              name: `${profileName}-${slug}`,
              type: "yum",
              upstreamUrl: "",
              localPath,
              publishUrl: `${publicBaseUrl}/${encodeURIComponent(profileName)}/distribution/${relative.replace(/^\.?\//, "")}`,
              syncSchedule: "",
              enabled: true,
              status: repomd.exists ? "ready" : "failed",
              lastSyncedAt: repomd.updatedAt,
              updatedAt: repomd.updatedAt,
              origin: "confluent",
              readOnly: true,
              profileName,
              variant,
              configFileName: `local-${slug}.repo`,
              generator: "scripts/post.sh -> add_local_repositories"
            });
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }

        const distsRoot = path.join(distribution, "dists");
        for (const suite of await directories(distsRoot)) {
          const release = await metadata(path.join(distsRoot, suite, "Release"));
          repositories.push({
            id: `confluent:${profileName}:apt-${suite}`,
            name: `${profileName}-apt-${suite}`,
            type: "apt",
            upstreamUrl: "",
            localPath: distribution,
            publishUrl: `${publicBaseUrl}/${encodeURIComponent(profileName)}/distribution`,
            syncSchedule: "",
            enabled: true,
            status: release.exists ? "ready" : "failed",
            lastSyncedAt: release.updatedAt,
            updatedAt: release.updatedAt,
            origin: "confluent",
            readOnly: true,
            profileName,
            variant: suite,
            configFileName: `confluent-${profileName}.list`,
            generator: "Confluent Debian/Ubuntu Profile 安装后配置"
          });
        }
      }
      return repositories;
    }
  };
}

export type SystemRepositoryDiscovery = ReturnType<typeof createSystemRepositoryDiscovery>;

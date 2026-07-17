import { z } from "zod";

const configSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().url().startsWith("postgresql://"),
  SESSION_SECRET: z.string().min(32),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4273),
  CONFLUENT_BIN_DIR: z.string().default("/opt/confluent/bin"),
  CONFLUENT_USER: z.string().default(""),
  CONFLUENT_PASSPHRASE: z.string().default(""),
  PRIVILEGED_AGENT_SOCKET: z.string().default("/run/confluent-ui-admin.sock"),
  SERVICE_CONFIG_MANIFEST_DIR: z.string().startsWith("/").default("/var/lib/confluent-ui/service-configs"),
  MATERIALIZE_MANIFEST_DIR: z.string().startsWith("/").default("/var/lib/confluent-ui/materialize"),
  ISO_IMPORT_MANIFEST_DIR: z.string().startsWith("/").default("/var/lib/confluent-ui/iso-imports"),
  ISO_LIBRARY_PATH: z.string().startsWith("/").default("/var/lib/confluent-ui/iso"),
  ISO_SCAN_PATHS: z.string().default("/var/lib/confluent-ui/iso"),
  ISO_BROWSER_ROOTS: z.string().default("/"),
  SCRIPT_SCAN_PATHS: z.string().default("/opt/confluent-script-library,/install/postscripts"),
  CONFLUENT_OS_PROFILE_DIR: z.string().startsWith("/").default("/var/lib/confluent/public/os"),
  CONFLUENT_PUBLIC_OS_URL: z.string().url().default("https://127.0.0.1/confluent-public/os"),
  LEGACY_DATABASE_PATH: z.string().startsWith("/").default("/var/lib/confluent-ui/platform.db"),
  WORKER_POLL_INTERVAL_MS: z.coerce.number().int().min(250).max(60_000).default(2_000),
  WORKER_LEASE_MS: z.coerce.number().int().min(5_000).max(30 * 60_000).default(60_000),
  WORKER_COMMAND_TIMEOUT_MS: z.coerce.number().int().min(30_000).max(60 * 60_000).default(10 * 60_000),
  WORKER_ACCEPTANCE_POLL_MS: z.coerce.number().int().min(5_000).max(10 * 60_000).default(30_000)
});

export type AppConfig = {
  nodeEnv: "development" | "test" | "production";
  databaseUrl: string;
  sessionSecret: string;
  host: string;
  port: number;
  confluentBinDir: string;
  confluentUser: string;
  confluentPassphrase: string;
  privilegedAgentSocket: string;
  serviceConfigManifestDirectory: string;
  materializeManifestDirectory: string;
  isoImportManifestDirectory: string;
  isoLibraryPath: string;
  isoScanPaths: string[];
  isoBrowserRoots: string[];
  scriptScanPaths: string[];
  confluentOsProfileDirectory: string;
  confluentPublicOsUrl: string;
  legacyDatabasePath: string;
  workerPollIntervalMs?: number;
  workerLeaseMs?: number;
  workerCommandTimeoutMs?: number;
  workerAcceptancePollMs?: number;
};

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const parsed = configSchema.safeParse(env);
  if (!parsed.success) {
    const fields = [...new Set(parsed.error.issues.map((issue) => String(issue.path[0] || "配置")))];
    throw new Error(`服务配置无效：${fields.join("、")}`);
  }
  return {
    nodeEnv: parsed.data.NODE_ENV,
    databaseUrl: parsed.data.DATABASE_URL,
    sessionSecret: parsed.data.SESSION_SECRET,
    host: parsed.data.HOST,
    port: parsed.data.PORT,
    confluentBinDir: parsed.data.CONFLUENT_BIN_DIR,
    confluentUser: parsed.data.CONFLUENT_USER,
    confluentPassphrase: parsed.data.CONFLUENT_PASSPHRASE,
    privilegedAgentSocket: parsed.data.PRIVILEGED_AGENT_SOCKET,
    serviceConfigManifestDirectory: parsed.data.SERVICE_CONFIG_MANIFEST_DIR,
    materializeManifestDirectory: parsed.data.MATERIALIZE_MANIFEST_DIR,
    isoImportManifestDirectory: parsed.data.ISO_IMPORT_MANIFEST_DIR,
    isoLibraryPath: parsed.data.ISO_LIBRARY_PATH,
    isoScanPaths: parsed.data.ISO_SCAN_PATHS.split(",").map((value) => value.trim()).filter(Boolean),
    isoBrowserRoots: parsed.data.ISO_BROWSER_ROOTS.split(",").map((value) => value.trim()).filter(Boolean),
    scriptScanPaths: parsed.data.SCRIPT_SCAN_PATHS.split(",").map((value) => value.trim()).filter(Boolean),
    confluentOsProfileDirectory: parsed.data.CONFLUENT_OS_PROFILE_DIR,
    confluentPublicOsUrl: parsed.data.CONFLUENT_PUBLIC_OS_URL,
    legacyDatabasePath: parsed.data.LEGACY_DATABASE_PATH,
    workerPollIntervalMs: parsed.data.WORKER_POLL_INTERVAL_MS,
    workerLeaseMs: parsed.data.WORKER_LEASE_MS,
    workerCommandTimeoutMs: parsed.data.WORKER_COMMAND_TIMEOUT_MS,
    workerAcceptancePollMs: parsed.data.WORKER_ACCEPTANCE_POLL_MS
  };
}

export function redactDatabaseUrl(databaseUrl: string): string {
  try {
    const parsed = new URL(databaseUrl);
    if (parsed.password) parsed.password = "***";
    return parsed.toString();
  } catch {
    return "[invalid database url]";
  }
}

export type V2Session = {
  authenticated: boolean;
  user?: string;
  displayName?: string;
  role?: string;
  roles?: string[];
  permissions?: string[];
  csrfToken?: string;
};

export type ServiceHealth = {
  key: string;
  name: string;
  status: "healthy" | "degraded" | "failed" | "unknown";
  summary: string;
  latencyMs: number | null;
  evidence: { units: Record<string, string>; ports: number[] };
  dependencyLevel: "required" | "conditional" | "recommended" | "platform";
  controlMode: "independent" | "inherited" | "protected";
};

export type DashboardTask = {
  id: string;
  name: string;
  status: string;
  progress: number;
  target: string;
  stage: string;
  createdAt: string;
};

export type DashboardAlert = {
  id: string;
  severity: "info" | "warning" | "critical";
  title: string;
  message: string;
  source: string;
  createdAt: string;
};

export type Dashboard = {
  metrics: { nodes: number; nodeGroups: number; nodeRoles: number; osImages: number };
  services: ServiceHealth[];
  nodeSummary: { running: number; installing: number; poweredOff: number; maintenance: number };
  disk: { mount: string; totalBytes: number; usedBytes: number; availableBytes: number; usedPercent: number };
  activeTasks: DashboardTask[];
  recentTasks: DashboardTask[];
  alerts: DashboardAlert[];
  sourceStatus: { confluent: "healthy" | "failed"; message: string };
  updatedAt: string;
};

export type ResourceNode = {
  id: string;
  name: string;
  purpose: string;
  lifecycleState: string;
  powerState: string;
  osProfile: string;
  syncStatus: string;
  groups: string[];
  pxeMac: string;
  plannedIp: string;
  bmcAddress: string;
  bmcReady: boolean;
  rootReady: boolean;
  role: { id: string; name: string } | null;
  updatedAt: string;
};

export type NodeRuntimeStatus = {
  nodeId: string;
  node: string;
  power: "on" | "off" | "unknown";
  osNetwork: "reachable" | "unreachable" | "unconfigured" | "unknown";
  bmcNetwork: "reachable" | "unreachable" | "unconfigured" | "unknown";
  checkedAt: string;
};

export type ResourceGroup = { id: string; name: string; description: string; memberExpression: string; source: string; syncStatus: string; members: string[]; updatedAt: string };
export type ResourceRole = { id: string; slug: string; name: string; description: string; nodeCount: number };

export type SoftwareRepository = {
  id: string;
  name: string;
  type: "yum" | "apt" | "pip" | "conda";
  upstreamUrl: string;
  localPath: string;
  publishUrl: string;
  syncSchedule: string;
  enabled: boolean;
  status: "draft" | "syncing" | "ready" | "failed" | "disabled";
  lastSyncedAt: string;
  updatedAt: string;
  origin?: "confluent" | "managed";
  readOnly?: boolean;
  profileName?: string;
  variant?: string;
  configFileName?: string;
  generator?: string;
};

export type LegacyMigrationIssue = {
  severity: "blocking" | "warning";
  code: string;
  resource: string;
  legacyId: string;
  field: string;
  value: string;
  message: string;
};

export type LegacyMigrationPreview = {
  source: { databaseName: string; sizeBytes: number; updatedAt: string };
  scannedAt: string;
  ready: boolean;
  totals: { legacyRecords: number; newRecords: number; mergeRecords: number; blockingIssues: number; warnings: number };
  resources: Array<{
    key: string;
    label: string;
    legacyCount: number;
    platformCount: number;
    newCount: number;
    mergeCount: number;
    conflictCount: number;
    status: "ready" | "attention" | "blocked";
  }>;
  issues: LegacyMigrationIssue[];
  notes: string[];
};

export type ServiceConfigSummary = {
  serviceId: string;
  key: string;
  name: string;
  version: number;
  status: "none" | "draft" | "validated" | "applied" | "failed" | "rolled_back";
  config: Record<string, unknown>;
  changeSummary: string;
  createdBy: string;
  createdAt: string;
  appliedAt: string;
};

export type PxeRootCredentialStatus = {
  group: string;
  configured: boolean;
};

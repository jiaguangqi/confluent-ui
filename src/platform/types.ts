export type Session = { authenticated: boolean; configured?: boolean; user?: string; role?: string; csrfToken?: string };

export type Workflow = {
  id: string;
  name: string;
  type: "new_cluster" | "add_nodes" | "reinstall_upgrade";
  status: string;
  currentStage: number;
  templateId: string;
  config: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};

export type NodePlan = {
  id: string;
  workflowId: string;
  hostname: string;
  purpose: string;
  nodeGroups: string[];
  nodeGroup: string;
  ipAddress: string;
  pxeMac: string;
  bmcAddress: string;
  bmcUserRef: string;
  bmcPasswordRef: string;
  rootPasswordRef: string;
  bmcPrivilege: string;
  bmcMethod: string;
  bmcCredentialConfigured: boolean;
  rootCredentialConfigured: boolean;
  bootMode: string;
  hardware: Record<string, boolean | string>;
  validation: { warnings?: string[] };
};

export type ActualNode = {
  name: string;
  status: string;
  ip: string;
  role: string;
  model: string;
  location: string;
  bmc: string;
  profile: string;
  groups: string;
  backendNote: string;
};

export type Group = { name: string; nodes: string[]; raw?: string };
export type NodeGroupRecord = { id: string; name: string; purpose: string; memberExpression: string; builtin: boolean; syncStatus: string; assignedNodes: string[] };

export type ProfileDiagnostic = {
  profile: string;
  directory: string;
  ready: boolean;
  format: "confluent-native" | "legacy-custom" | "unknown";
  installConfigSource: "confluent-default" | "profile-custom" | "missing";
  installerType: "kickstart" | "autoinstall" | "autoyast" | "preseed" | "unknown";
  installConfigPath: string;
  checks: { profileYaml: boolean; bootIpxe: boolean; installConfig: boolean; nativeProfile: boolean };
  repositoryChecks: Array<{ url: string; ok: boolean; status: number }>;
  errors: Array<{ code: string; message: string; detail: string }>;
  warnings: Array<{ code: string; message: string; detail: string }>;
  template: { id: string; name: string; status: string; version: number } | null;
  templates: Array<{ id: string; name: string; status: string; version: number; installerType: string; deploymentProfileName: string; materializationStatus: string }>;
  templateCount: number;
  templateState: "missing" | "published" | "draft";
};

export type Overview = {
  success: boolean;
  backend: string;
  version: string;
  nodes: ActualNode[];
  groups: Group[];
  profiles: string[];
  profileDiagnostics?: ProfileDiagnostic[];
  discovery: { count: number; rows: Array<Record<string, string>> };
  hardware: { available: boolean; timedOut: boolean; message: string };
  warnings: string[];
};

export type InstallerType = "kickstart" | "autoinstall" | "autoyast" | "preseed" | "weasel";

export type ImageRecord = { id: string; name: string; osFamily: string; version: string; arch: string; sourcePath: string; profileName: string; checksum: string; status: string; installerType: InstallerType; templateCount: number; createdAt?: string; updatedAt?: string };

export type InstallTemplate = {
  id: string;
  name: string;
  imageId: string;
  imageName: string;
  imageFamily: string;
  profileName: string;
  installerType: InstallerType;
  timezone: string;
  partitioning: string;
  packages: string[];
  services: string[];
  syncFiles: string[];
  customConfig: string;
  status: string;
  version: number;
  deploymentProfileName: string;
  materializationStatus: "not_generated" | "ready" | "failed" | "stale";
  materializedAt: string;
  materializationError: string;
  deploymentCount?: number;
  roleCount?: number;
  createdAt?: string;
  updatedAt?: string;
};

export type ScriptVersion = { id: string; version: number; content: string; checksum: string; riskLevel: string; publishedAt: string };
export type ScriptRecord = {
  id: string;
  slug: string;
  name: string;
  category: "prescript" | "postscript";
  language: "bash" | "python";
  stage: "pre" | "post" | "firstboot";
  description: string;
  status: string;
  currentVersionId: string;
  currentVersion: ScriptVersion | null;
  latestVersion?: ScriptVersion | null;
};

export type ScriptAssignment = { id: string; scopeType: string; scopeName: string; scriptId: string; versionId: string; mode: string; enabled: boolean; sortOrder: number };

export type ScriptPolicy = {
  id: string;
  name: string;
  description: string;
  scopeType: "global" | "group" | "node";
  priority: number;
  enabled: boolean;
  isDefault: boolean;
  syncStatus: "pending" | "synced" | "failed";
  lastAppliedAt: string;
  lastError: string;
  groupNames: string[];
  nodeNames: string[];
  excludedNodeNames: string[];
  effectiveNodeNames: string[];
  scripts: Array<{ scriptId: string; scriptName: string; versionId: string; version: number; sortOrder: number; params: Record<string,unknown> }>;
};

export type Job = {
  id: string;
  type: string;
  name: string;
  target: { expression?: string; nodes?: string[] };
  status: string;
  progress: number;
  message: string;
  createdAt: string;
  nodes: Array<{ node: string; state: string; stage: string; progress: number; message: string; lastObservedAt?: string }>;
};

export type JobEvent = {
  id: number;
  type: string;
  stream: "system" | "stdout" | "stderr";
  node: string;
  message: string;
  details: Record<string, unknown>;
  createdAt: string;
};

export type OperationPlan = { action: string; label: string; target: string; nodes: string[]; nodeCount: number; risk: string; confirmText: string; commandPreview: string };

export type DashboardData = {
  summary: { workflows: number; nodePlans: number; templates: number; scripts: number; activeJobs: number };
  workflows: Workflow[];
  jobs: Job[];
};

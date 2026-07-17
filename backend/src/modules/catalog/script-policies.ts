export type PolicyNode = { id: string; name: string; groups: string[] };

export type PolicyScript = {
  scriptId: string;
  scriptName?: string;
  versionId: string;
  version?: number;
  slug: string;
  language: string;
  stage: string;
  sortOrder: number;
  content: string;
  checksum: string;
  params?: Record<string,unknown>;
};

export type ScriptPolicyRule = {
  id: string;
  name: string;
  description?: string;
  scopeType: "global" | "group" | "node";
  priority: number;
  enabled: boolean;
  isDefault: boolean;
  syncStatus?: string;
  lastAppliedAt?: string;
  lastError?: string;
  createdAt?: string;
  updatedAt?: string;
  groupNames: string[];
  nodeNames: string[];
  excludedNodeNames: string[];
  scripts: PolicyScript[];
};

export type ResolvedPolicyScript = PolicyScript & {
  targetMode: "all" | "nodes";
  nodes: string[];
  scopes: string[];
};

function matchesSpecificPolicy(policy: ScriptPolicyRule,node: PolicyNode) {
  if (!policy.enabled || policy.scopeType === "global" || policy.isDefault) return false;
  if (policy.excludedNodeNames.includes(node.name)) return false;
  return policy.nodeNames.includes(node.name) || policy.groupNames.some((group) => node.groups.includes(group));
}

export function effectivePolicyNodes(policy: Pick<ScriptPolicyRule,"scopeType" | "groupNames" | "nodeNames" | "excludedNodeNames">,nodes: PolicyNode[]) {
  if (policy.scopeType === "global") return nodes.map((node) => node.name).sort((a,b) => a.localeCompare(b));
  return nodes
    .filter((node) => !policy.excludedNodeNames.includes(node.name))
    .filter((node) => policy.nodeNames.includes(node.name) || policy.groupNames.some((group) => node.groups.includes(group)))
    .map((node) => node.name)
    .sort((a,b) => a.localeCompare(b));
}

export function resolvePolicyScripts(nodes: PolicyNode[],policies: ScriptPolicyRule[]): ResolvedPolicyScript[] {
  const defaults = policies.filter((policy) => policy.enabled && policy.scopeType === "global" && policy.isDefault);
  const selectedByNode = new Map<string,Map<string,{ script: PolicyScript; scopes: Set<string>; priority: number }>>();

  for (const node of nodes) {
    const specific = policies.filter((policy) => matchesSpecificPolicy(policy,node));
    const applicable = (specific.length ? specific : defaults).sort((a,b) => a.priority - b.priority || a.name.localeCompare(b.name));
    const selected = new Map<string,{ script: PolicyScript; scopes: Set<string>; priority: number }>();
    for (const policy of applicable) {
      for (const script of policy.scripts) {
        const current = selected.get(script.scriptId);
        if (!current || policy.priority >= current.priority) {
          selected.set(script.scriptId,{ script,priority:policy.priority,scopes:new Set([policy.name]) });
        } else {
          current.scopes.add(policy.name);
        }
      }
    }
    selectedByNode.set(node.name,selected);
  }

  if (!nodes.length) {
    const selected = new Map<string,{ script: PolicyScript; scopes: Set<string>; priority: number }>();
    for (const policy of defaults.sort((a,b) => a.priority - b.priority)) {
      for (const script of policy.scripts) selected.set(script.scriptId,{ script,priority:policy.priority,scopes:new Set([policy.name]) });
    }
    selectedByNode.set("",selected);
  }

  const grouped = new Map<string,{ script: PolicyScript; nodes: Set<string>; scopes: Set<string> }>();
  for (const [nodeName,selected] of selectedByNode) {
    for (const value of selected.values()) {
      const key = `${value.script.scriptId}:${value.script.versionId}:${value.script.stage}:${value.script.sortOrder}`;
      const row = grouped.get(key) || { script:value.script,nodes:new Set<string>(),scopes:new Set<string>() };
      if (nodeName) row.nodes.add(nodeName);
      for (const scope of value.scopes) row.scopes.add(scope);
      grouped.set(key,row);
    }
  }

  const allNodes = nodes.map((node) => node.name).sort((a,b) => a.localeCompare(b));
  return Array.from(grouped.values()).map((row) => {
    const targetNodes = Array.from(row.nodes).sort((a,b) => a.localeCompare(b));
    const appliesToAll = !nodes.length || (targetNodes.length === allNodes.length && targetNodes.every((node,index) => node === allNodes[index]));
    const targetMode: "all" | "nodes" = appliesToAll ? "all" : "nodes";
    return { ...row.script,targetMode,nodes:appliesToAll ? [] : targetNodes,scopes:Array.from(row.scopes).sort() };
  }).sort((a,b) => a.sortOrder - b.sortOrder || a.stage.localeCompare(b.stage) || a.slug.localeCompare(b.slug));
}

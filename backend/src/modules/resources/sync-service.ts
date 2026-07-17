type ResourceSnapshot = {
  nodes: string[];
  groups: Array<{ name: string; members: string[] }>;
};

type ResourceSyncDependencies = {
  confluent: {
    listNodes: (target?: string) => Promise<string[]>;
    listGroups: () => Promise<string[]>;
  };
  repository: {
    applySnapshot: (snapshot: ResourceSnapshot) => Promise<{ nodes: number; groups: number; memberships: number }>;
  };
};

export function createResourceSyncService(dependencies: ResourceSyncDependencies) {
  return {
    async sync() {
      const [nodes, groupNames] = await Promise.all([
        dependencies.confluent.listNodes("everything"),
        dependencies.confluent.listGroups()
      ]);
      const conflicts = nodes.filter((node) => groupNames.includes(node));
      if (conflicts.length) throw new Error(`节点名与节点组名冲突：${conflicts.join("、")}`);
      const memberships = await Promise.all(groupNames.map(async (name) => ({
        name,
        members: await dependencies.confluent.listNodes(name)
      })));
      return await dependencies.repository.applySnapshot({
        nodes: [...nodes].sort((a, b) => a.localeCompare(b)),
        groups: memberships.sort((a, b) => a.name.localeCompare(b.name))
      });
    }
  };
}

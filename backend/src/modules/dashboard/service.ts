import type { ServiceHealth } from "../services/health.js";

export type NodeSummary = { running: number; installing: number; poweredOff: number; maintenance: number };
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
export type DiskUsage = {
  mount: string;
  totalBytes: number;
  usedBytes: number;
  availableBytes: number;
  usedPercent: number;
};

type DashboardDependencies = {
  confluent: {
    listNodes: () => Promise<string[]>;
    listGroups: () => Promise<string[]>;
    listDeploymentProfiles: () => Promise<{ distributions: string[]; profiles: string[] }>;
  };
  repository: {
    getRoleCount: () => Promise<number>;
    getNodeSummary: () => Promise<NodeSummary>;
    getActiveTasks: () => Promise<DashboardTask[]>;
    getRecentTasks: () => Promise<DashboardTask[]>;
    getOpenAlerts: () => Promise<DashboardAlert[]>;
  };
  getServices: () => Promise<ServiceHealth[]>;
  getDisk: () => Promise<DiskUsage>;
  syncTasks?: () => Promise<unknown>;
  syncNodeStatus?: () => Promise<unknown>;
  now?: () => Date;
};

function reason(error: unknown) {
  return error instanceof Error ? error.message : "探测失败";
}

function generatedServiceAlerts(services: ServiceHealth[], now: Date): DashboardAlert[] {
  return services.filter((service) => service.status === "failed" || service.status === "degraded").map((service) => ({
    id: `service:${service.key}`,
    severity: service.status === "failed" ? "critical" : "warning",
    title: service.status === "failed" ? `${service.name} 服务不可用` : `${service.name} 服务状态异常`,
    message: service.summary,
    source: `service:${service.key}`,
    createdAt: now.toISOString()
  }));
}

export function createDashboardService(dependencies: DashboardDependencies) {
  let nodeStatusSync: Promise<unknown> | null = null;

  function refreshNodeStatusInBackground() {
    if (!dependencies.syncNodeStatus || nodeStatusSync) return;
    nodeStatusSync = Promise.resolve()
      .then(() => dependencies.syncNodeStatus?.())
      .catch((error) => {
        console.error(JSON.stringify({
          event: "dashboard.node-status-sync.failed",
          message: reason(error)
        }));
      })
      .finally(() => { nodeStatusSync = null; });
  }

  return {
    async getDashboard() {
      const now = (dependencies.now || (() => new Date()))();
      let taskSyncError = "";
      refreshNodeStatusInBackground();
      try { await dependencies.syncTasks?.(); }
      catch (error) { taskSyncError = reason(error); }
      const [nodes, groups, profiles, roleCount, nodeSummary, activeTasks, recentTasks, storedAlerts, services, disk] = await Promise.allSettled([
        dependencies.confluent.listNodes(),
        dependencies.confluent.listGroups(),
        dependencies.confluent.listDeploymentProfiles(),
        dependencies.repository.getRoleCount(),
        dependencies.repository.getNodeSummary(),
        dependencies.repository.getActiveTasks(),
        dependencies.repository.getRecentTasks(),
        dependencies.repository.getOpenAlerts(),
        dependencies.getServices(),
        dependencies.getDisk()
      ]);
      const sourceErrors = [nodes, groups, profiles]
        .filter((item) => item.status === "rejected")
        .map((item) => reason((item as PromiseRejectedResult).reason));
      const serviceValues = services.status === "fulfilled" ? services.value : [];
      const storedAlertValues = storedAlerts.status === "fulfilled" ? storedAlerts.value : [];
      const severityOrder = { critical: 0, warning: 1, info: 2 } as const;
      const taskSyncAlerts: DashboardAlert[] = taskSyncError ? [{
        id: "task-sync:legacy",
        severity: "warning",
        title: "任务记录同步失败",
        message: taskSyncError,
        source: "task-sync:legacy",
        createdAt: now.toISOString()
      }] : [];
      const alerts = [...generatedServiceAlerts(serviceValues, now), ...taskSyncAlerts, ...storedAlertValues]
        .filter((item, index, all) => all.findIndex((candidate) => candidate.id === item.id) === index)
        .sort((left, right) => severityOrder[left.severity] - severityOrder[right.severity]);

      return {
        metrics: {
          nodes: nodes.status === "fulfilled" ? nodes.value.length : 0,
          nodeGroups: groups.status === "fulfilled" ? groups.value.length : 0,
          nodeRoles: roleCount.status === "fulfilled" ? roleCount.value : 0,
          osImages: profiles.status === "fulfilled" ? profiles.value.profiles.length : 0
        },
        services: serviceValues,
        nodeSummary: nodeSummary.status === "fulfilled" ? nodeSummary.value : { running: 0, installing: 0, poweredOff: 0, maintenance: 0 },
        disk: disk.status === "fulfilled" ? disk.value : { mount: "/", totalBytes: 0, usedBytes: 0, availableBytes: 0, usedPercent: 0 },
        activeTasks: activeTasks.status === "fulfilled" ? activeTasks.value : [],
        recentTasks: recentTasks.status === "fulfilled" ? recentTasks.value : [],
        alerts,
        sourceStatus: {
          confluent: sourceErrors.length ? "failed" : "healthy",
          message: sourceErrors.join("；")
        },
        updatedAt: now.toISOString()
      };
    }
  };
}

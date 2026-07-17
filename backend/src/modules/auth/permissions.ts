export type PermissionKey =
  | "dashboard.read" | "resources.read" | "resources.write"
  | "operations.read" | "operations.execute"
  | "catalog.read" | "catalog.write"
  | "repositories.read" | "repositories.write"
  | "services.read" | "services.write"
  | "migration.execute" | "audit.read" | "rbac.manage";

const readMethods = new Set(["GET","HEAD","OPTIONS"]);

export function requiredPermission(method: string, path: string): PermissionKey | null {
  const read = readMethods.has(method.toUpperCase());
  if (path.startsWith("/api/v2/auth/") || path === "/api/v2/health") return null;
  if (path === "/api/v2/dashboard" || path === "/api/v2/confluent/overview") return "dashboard.read";
  if (path === "/api/v2/services/health") return "services.read";
  if (path.startsWith("/api/v2/service-configs")) return read ? "services.read" : "services.write";
  if (path.startsWith("/api/v2/resources")) return read ? "resources.read" : "resources.write";
  if (path.startsWith("/api/v2/repositories")) return read ? "repositories.read" : "repositories.write";
  if (path.startsWith("/api/v2/migrations")) return "migration.execute";
  if (path.startsWith("/api/v2/rbac")) return "rbac.manage";
  if (path.startsWith("/api/v2/platform/jobs")) return "operations.read";
  if (path.startsWith("/api/v2/platform/operations")) return read ? "operations.read" : "operations.execute";
  if (/^\/api\/v2\/platform\/(workflows|node-groups|node-plans)/.test(path)) return read ? "resources.read" : "resources.write";
  if (/^\/api\/v2\/platform\/(iso-imports|images|templates|scripts|script-policies|script-assignments)/.test(path)) return read ? "catalog.read" : "catalog.write";
  return null;
}

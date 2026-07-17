import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../shared/errors.js";
import type { SoftwareRepositoryInput } from "./repository.js";
import type { SystemRepositoryDiscovery } from "./system-discovery.js";

type Store = {
  list: () => Promise<unknown[]>;
  create: (input: SoftwareRepositoryInput) => Promise<unknown>;
  update: (id: string, input: SoftwareRepositoryInput) => Promise<unknown | null>;
  disable: (id: string) => Promise<boolean>;
  enable: (id: string) => Promise<boolean>;
};

const schema = z.object({
  name: z.string().trim().min(2).max(128).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/, "名称只能包含字母、数字、点、下划线和连字符"),
  type: z.enum(["yum", "apt", "pip", "conda"]),
  upstreamUrl: z.string().trim().url().or(z.literal("")),
  localPath: z.string().trim().startsWith("/").max(512),
  publishUrl: z.string().trim().url().or(z.literal("")),
  syncSchedule: z.string().trim().max(128)
});

function parse(body: unknown): SoftwareRepositoryInput {
  const result = schema.safeParse(body);
  if (!result.success) throw new AppError(400, "VALIDATION_ERROR", "请检查软件源名称、类型、URL 和本地绝对路径。", { fields: result.error.flatten().fieldErrors });
  return result.data;
}

function duplicate(error: unknown): never {
  if (typeof error === "object" && error && "code" in error && (error as { code: string }).code === "23505") {
    throw new AppError(409, "REPOSITORY_CONFLICT", "软件源名称或本地路径已经存在。");
  }
  throw error;
}

export function registerRepositoryRoutes(app: FastifyInstance, store?: Store, systemDiscovery?: SystemRepositoryDiscovery) {
  app.get("/api/v2/repositories", async () => {
    const [system,managed] = await Promise.all([systemDiscovery?.list() || Promise.resolve([]),store?.list() || Promise.resolve([])]);
    return { success: true, data: [...system,...managed], message: `已发现 ${system.length} 个系统安装源和 ${managed.length} 个扩展软件源` };
  });
  app.post("/api/v2/repositories", async (request, reply) => {
    if (!store) throw new AppError(503, "REPOSITORY_STORE_UNAVAILABLE", "软件源数据库暂时不可用。");
    try {
      const value = await store.create(parse(request.body));
      reply.code(201);
      return { success: true, data: value, message: "软件源配置已保存" };
    } catch (error) { return duplicate(error); }
  });
  app.put<{ Params: { id: string } }>("/api/v2/repositories/:id", async (request) => {
    if (!store) throw new AppError(503, "REPOSITORY_STORE_UNAVAILABLE", "软件源数据库暂时不可用。");
    try {
      const value = await store.update(request.params.id, parse(request.body));
      if (!value) throw new AppError(404, "REPOSITORY_NOT_FOUND", "软件源不存在。");
      return { success: true, data: value, message: "软件源配置已更新" };
    } catch (error) { return duplicate(error); }
  });
  app.delete<{ Params: { id: string } }>("/api/v2/repositories/:id", async (request) => {
    if (!store) throw new AppError(503, "REPOSITORY_STORE_UNAVAILABLE", "软件源数据库暂时不可用。");
    if (!await store.disable(request.params.id)) throw new AppError(404, "REPOSITORY_NOT_FOUND", "软件源不存在。");
    return { success: true, data: {}, message: "软件源已禁用，历史同步记录已保留" };
  });
  app.post<{ Params: { id: string } }>("/api/v2/repositories/:id/enable", async (request) => {
    if (!store) throw new AppError(503, "REPOSITORY_STORE_UNAVAILABLE", "软件源数据库暂时不可用。");
    if (!await store.enable(request.params.id)) throw new AppError(404, "REPOSITORY_NOT_FOUND", "软件源不存在。");
    return { success: true, data: {}, message: "软件源已重新启用，请在同步执行器开放后验证内容" };
  });
}

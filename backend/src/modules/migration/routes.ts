import type { FastifyInstance } from "fastify";
import { AppError } from "../../shared/errors.js";

type Preview = { ready?:boolean;totals?:{ blockingIssues?:number };issues?:unknown[] };

export function registerMigrationRoutes(
  app: FastifyInstance,
  service?: { preview: () => Promise<unknown> },
  importer?: { import: (actor:string) => Promise<unknown> }
) {
  app.get("/api/v2/migrations/legacy-preview", async () => {
    if (!service) return { success: true, data: null, message: "旧版数据迁移盘点未配置" };
    return { success: true, data: await service.preview(), message: "旧版数据迁移盘点完成" };
  });
  app.post("/api/v2/migrations/legacy-import",async (request,reply) => {
    if (!service || !importer) throw new AppError(503,"LEGACY_MIGRATION_UNAVAILABLE","旧版数据迁移服务未配置。");
    if (String(request.headers["x-forwarded-proto"] || "").toLowerCase() !== "https") {
      throw new AppError(426,"HTTPS_REQUIRED","旧版数据迁移只能通过 HTTPS 执行。");
    }
    const body=(request.body || {}) as { execute?:boolean;confirmText?:string };
    if (body.execute !== true || body.confirmText !== "IMPORT LEGACY DATA") {
      throw new AppError(422,"LEGACY_MIGRATION_CONFIRMATION_INVALID","请输入 IMPORT LEGACY DATA 确认一次性迁移。");
    }
    const preview=await service.preview() as Preview;
    if (preview.ready === false) {
      throw new AppError(409,"LEGACY_MIGRATION_BLOCKED","旧版数据存在阻断冲突，请先根据预检结果修复。",{ blockingIssues:preview.totals?.blockingIssues || 0,issues:preview.issues || [] });
    }
    const data=await importer.import(request.principal?.username || request.session?.user || "unknown");
    return reply.code(201).send({ success:true,data,message:"旧版 SQLite 数据已显式迁移；服务启动不会再次自动导入。" });
  });
}

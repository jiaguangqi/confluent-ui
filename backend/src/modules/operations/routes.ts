import type { FastifyInstance, FastifyRequest } from "fastify";
import { AppError } from "../../shared/errors.js";
import type { OperationService } from "./service.js";
import { operationActions } from "./service.js";

function isHttps(request: FastifyRequest) { return request.protocol === "https" || String(request.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https"; }

export function registerOperationRoutes(app: FastifyInstance, service?: OperationService) {
  if (!service) return;
  app.get("/api/v2/platform/operations/actions",async () => ({ success:true,actions:operationActions }));
  app.get<{ Params:{ id:string } }>("/api/v2/platform/jobs/:id/events",async (request) => ({
    success:true,events:await service.listEvents(request.params.id),message:"逐节点事件已加载。"
  }));
  app.post("/api/v2/platform/operations/preview",async (request) => ({ success:true,executed:false,message:"目标范围已解析，请核对后输入目标范围确认。",plan:await service.preview(request.body as never) }));
  app.post("/api/v2/platform/operations/execute",async (request,reply) => {
    if (!isHttps(request)) throw new AppError(426,"HTTPS_REQUIRED","批量写操作只能通过 HTTPS 执行。");
    const idempotencyKey = String(request.headers["idempotency-key"] || "").trim();
    const result = await service.execute({ ...(request.body as Record<string, unknown>),idempotencyKey } as never,request.session?.user || "unknown");
    return reply.code(result.executed ? 202 : 200).send({ success:true,...result,message:result.executed ? "批量操作已进入 PostgreSQL 持久化队列。" : "请完成确认后再执行。" });
  });
}

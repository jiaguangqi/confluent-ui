import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { AppError } from "../../shared/errors.js";
import type { AuthRepository } from "./repository.js";

const username = z.string().trim().min(2).max(64).regex(/^[a-zA-Z0-9._-]+$/, "账号只允许字母、数字、点、下划线和连字符");
const userSchema = z.object({
  username,
  displayName:z.string().trim().min(1).max(64),
  password:z.string().min(12).max(1024).optional().default(""),
  status:z.enum(["active","disabled"]).default("active"),
  roles:z.array(z.string().trim().min(1).max(64)).max(20).default([]).transform((value) => [...new Set(value)])
});

function parse(body: unknown) {
  const result = userSchema.safeParse(body);
  if (!result.success) throw new AppError(422,"RBAC_VALIDATION_FAILED","请检查账号、密码、状态和角色。",{ fields:result.error.flatten().fieldErrors });
  return result.data;
}

function mapError(error: unknown): never {
  const value=error as { code?:string;constraint?:string;message?:string;missing?:string[] };
  if (value.code === "RBAC_ROLE_NOT_FOUND") throw new AppError(409,"RBAC_ROLE_NOT_FOUND","所选角色不存在，请刷新后重试。",{ missing:value.missing || [] });
  if (value.code === "RBAC_PASSWORD_REQUIRED") throw new AppError(422,"RBAC_PASSWORD_REQUIRED","新用户密码至少 12 位。") ;
  if (value.code === "RBAC_LAST_ADMIN") throw new AppError(409,"RBAC_LAST_ADMIN","至少保留一个启用的平台管理员。") ;
  if (value.code === "23505") throw new AppError(409,"RBAC_USERNAME_EXISTS","该管理员账号已经存在。") ;
  throw error;
}

export function registerRbacRoutes(app: FastifyInstance, repository?: AuthRepository) {
  if (!repository) return;
  app.get("/api/v2/rbac/users",async () => ({ success:true,data:await repository.listUsers(),message:"用户列表已加载" }));
  app.get("/api/v2/rbac/roles",async () => ({ success:true,data:await repository.listRoles(),message:"角色权限已加载" }));
  app.post("/api/v2/rbac/users",async (request,reply) => {
    try { const data=await repository.createUser(parse(request.body)); return reply.code(201).send({ success:true,data,message:"用户已创建" }); }
    catch (error) { return mapError(error); }
  });
  app.put<{ Params:{ id:string } }>("/api/v2/rbac/users/:id",async (request) => {
    try { const data=await repository.updateUser(request.params.id,parse(request.body)); if (!data) throw new AppError(404,"RBAC_USER_NOT_FOUND","用户不存在。"); return { success:true,data,message:"用户与角色已更新" }; }
    catch (error) { return mapError(error); }
  });
}

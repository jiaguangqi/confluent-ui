import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { AppConfig } from "../../config.js";
import { AppError } from "../../shared/errors.js";
import { verifyPassword } from "./password.js";
import { buildSessionCookie, createSessionToken } from "./session.js";
import type { AuthRepository } from "./repository.js";

const loginSchema = z.object({ account: z.string().trim().min(1).max(128), password: z.string().min(1).max(1024) });

export function registerAuthRoutes(
  app: FastifyInstance,
  options: { config: AppConfig; adminUser: string; passwordHash: string; authRepository?: AuthRepository }
) {
  app.get("/api/v2/auth/session", async (request) => {
    const session = request.session;
    return {
      success: true,
      data: session
        ? {
            authenticated: true,
            user: request.principal?.username || session.user,
            displayName: request.principal?.displayName || session.user,
            role: request.principal?.roleNames[0] || session.role,
            roles: request.principal?.roles || session.roles || [],
            permissions: request.principal?.permissions || session.permissions || [],
            csrfToken: session.csrf
          }
        : { authenticated: false },
      message: session ? "已登录" : "未登录"
    };
  });

  app.post("/api/v2/auth/login", async (request, reply) => {
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) throw new AppError(400, "VALIDATION_ERROR", "请输入管理员账号和密码。");
    const principal = options.authRepository
      ? await options.authRepository.authenticate(parsed.data.account,parsed.data.password)
      : parsed.data.account === options.adminUser && verifyPassword(parsed.data.password,options.passwordHash)
        ? { userId:"",username:parsed.data.account,displayName:parsed.data.account,roles:["platform-admin"],roleNames:["平台管理员"],permissions:["*"] }
        : null;
    if (!principal) {
      throw new AppError(401, "INVALID_CREDENTIALS", "用户名或密码不正确。");
    }
    const session = createSessionToken({
      user:principal.username,
      userId:principal.userId,
      role:principal.roleNames[0] || "平台用户",
      roles:principal.roles,
      permissions:principal.permissions
    }, options.config.sessionSecret);
    reply.header("set-cookie", buildSessionCookie(session.token, { secure: options.config.nodeEnv === "production" }));
    return {
      success: true,
      data: {
        authenticated:true,user:session.payload.user,displayName:principal.displayName,role:session.payload.role,
        roles:principal.roles,permissions:principal.permissions,csrfToken:session.payload.csrf
      },
      message: "登录成功"
    };
  });

  app.post("/api/v2/auth/logout", async (_request, reply) => {
    reply.header("set-cookie", buildSessionCookie("", { secure: options.config.nodeEnv === "production", clear: true }));
    return { success: true, data: {}, message: "已退出登录" };
  });
}

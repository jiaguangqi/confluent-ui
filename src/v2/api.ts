import { ApiError } from "../platform/api";
import type { V2Session } from "./types";

type Envelope<T> = { success: boolean; data: T; message: string; code?: string; details?: unknown };
type Options = RequestInit & { csrfToken?: string };

export async function v2Request<T>(path: string, options: Options = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  if (options.csrfToken) headers.set("x-csrf-token", options.csrfToken);
  const method = String(options.method || "GET").toUpperCase();
  if (!["GET","HEAD","OPTIONS"].includes(method) && !headers.has("idempotency-key")) {
    headers.set("idempotency-key",globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`);
  }
  const response = await fetch(path, { ...options, headers, credentials: "same-origin" });
  const payload = await response.json().catch(() => ({ success: false, message: "服务器返回了无法识别的响应。" })) as Envelope<T>;
  if (!response.ok || payload.success === false) throw new ApiError(payload.message || `请求失败（${response.status}）`, response.status, payload.code || "API_ERROR", payload.details);
  return payload.data;
}

export const getV2Session = () => v2Request<V2Session>("/api/v2/auth/session");
export const loginV2 = (account: string, password: string) => v2Request<V2Session>("/api/v2/auth/login", { method: "POST", body: JSON.stringify({ account, password }) });
export const logoutV2 = (csrfToken: string) => v2Request<Record<string, never>>("/api/v2/auth/logout", { method: "POST", csrfToken });

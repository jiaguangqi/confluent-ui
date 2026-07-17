import type { Session } from "./types";

export class ApiError extends Error {
  status: number;
  code: string;
  details: unknown;

  constructor(message: string, status = 500, code = "API_ERROR", details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type RequestOptions = RequestInit & { csrfToken?: string };

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  if (options.csrfToken) headers.set("x-csrf-token", options.csrfToken);
  const method = String(options.method || "GET").toUpperCase();
  if (!["GET","HEAD","OPTIONS"].includes(method) && !headers.has("idempotency-key")) {
    headers.set("idempotency-key",globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(16).slice(2)}`);
  }
  const response = await fetch(path, { ...options, headers, credentials: "same-origin" });
  const payload = await response.json().catch(() => ({ success: false, message: "服务器返回了无法识别的响应。" })) as Record<string, unknown>;
  if (!response.ok || payload.success === false) {
    throw new ApiError(String(payload.message || `请求失败（${response.status}）`), response.status, String(payload.code || "API_ERROR"), payload);
  }
  return payload as T;
}

export function getSession() {
  return apiRequest<Session>("/api/auth/session");
}

export function login(account: string, password: string) {
  return apiRequest<Session & { success: true }>("/api/auth/login", { method: "POST", body: JSON.stringify({ account, password }) });
}

export function logout(csrfToken: string) {
  return apiRequest<{ success: true }>("/api/auth/logout", { method: "POST", csrfToken });
}

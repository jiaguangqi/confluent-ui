import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export type SessionPayload = {
  user: string;
  role: string;
  userId?: string;
  roles?: string[];
  permissions?: string[];
  csrf: string;
  iat: number;
  exp: number;
};

function sign(value: string, secret: string) {
  return createHmac("sha256", secret).update(value).digest("base64url");
}

export function createSessionToken(
  input: Omit<SessionPayload, "iat" | "exp" | "csrf"> & { csrf?: string },
  secret: string,
  options: { now?: number; ttlMs?: number } = {}
) {
  const now = options.now ?? Date.now();
  const payload: SessionPayload = {
    ...input,
    csrf: input.csrf || randomBytes(24).toString("base64url"),
    iat: now,
    exp: now + (options.ttlMs ?? 8 * 60 * 60 * 1000)
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return { token: `${encoded}.${sign(encoded, secret)}`, payload };
}

export function verifySessionToken(token: string, secret: string, now = Date.now()): SessionPayload | null {
  if (!token || !token.includes(".")) return null;
  const [encoded, supplied] = token.split(".", 2);
  const expected = sign(encoded, secret);
  const suppliedBuffer = Buffer.from(supplied || "");
  const expectedBuffer = Buffer.from(expected);
  if (suppliedBuffer.length !== expectedBuffer.length || !timingSafeEqual(suppliedBuffer, expectedBuffer)) return null;
  try {
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as SessionPayload;
    if (!Number.isFinite(payload.exp) || payload.exp <= now || !payload.user || !payload.csrf) return null;
    return payload;
  } catch {
    return null;
  }
}

export function csrfMatches(session: SessionPayload, supplied: unknown) {
  if (!session.csrf || typeof supplied !== "string") return false;
  const left = Buffer.from(session.csrf);
  const right = Buffer.from(supplied);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function parseCookies(header = "") {
  return Object.fromEntries(header.split(";").map((part) => part.trim()).filter(Boolean).map((part) => {
    const index = part.indexOf("=");
    const key = index === -1 ? part : part.slice(0, index);
    const raw = index === -1 ? "" : part.slice(index + 1);
    try { return [key, decodeURIComponent(raw)]; }
    catch { return [key, raw]; }
  }));
}

export function buildSessionCookie(token: string, options: { secure?: boolean; clear?: boolean } = {}) {
  const values = [
    `confluent_ui_session=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${options.clear ? 0 : 8 * 60 * 60}`
  ];
  if (options.secure) values.push("Secure");
  return values.join("; ");
}

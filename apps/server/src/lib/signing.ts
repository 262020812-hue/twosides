import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Minimal HMAC-signed expiring token (compact JWS-like, HS256).
 * Payload: base64url(JSON {sub, role, exp}) . base64url(HMAC)
 */
export interface TokenPayload {
  sub: string;
  role: string;
  exp: number;
}

export function signToken(payload: Omit<TokenPayload, "exp"> & { ttlSec?: number }, secret: string): string {
  const exp = Math.floor(Date.now() / 1000) + (payload.ttlSec ?? 8 * 3600);
  const body = Buffer.from(JSON.stringify({ sub: payload.sub, role: payload.role, exp })).toString("base64url");
  const sig = createHmac("sha256", secret).update(body).digest("base64url");
  return `${body}.${sig}`;
}

export function verifyToken(token: string, secret: string): TokenPayload | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  const expected = createHmac("sha256", secret).update(body).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as TokenPayload;
    if (typeof payload.exp !== "number" || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

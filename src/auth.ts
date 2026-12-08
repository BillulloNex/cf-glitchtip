/**
 * Admin auth for the dashboard, read API and MCP: one ADMIN_TOKEN (wrangler secret).
 *  - API / MCP: `Authorization: Bearer <ADMIN_TOKEN>`
 *  - Dashboard: POST /api/login with the token sets an HttpOnly session cookie (HMAC-signed expiry).
 */
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { Env } from "./env";
import { sha256Hex, timingSafeEqual, toHex } from "./lib/util";

const enc = new TextEncoder();
const SESSION_COOKIE = "beelogs_session";
const SESSION_DAYS = 30;

async function sign(env: Env, payload: string): Promise<string> {
  const material = await sha256Hex(`beelogs-session:${env.ADMIN_TOKEN ?? ""}`);
  const key = await crypto.subtle.importKey("raw", enc.encode(material), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return toHex(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(payload))));
}

export function checkToken(env: Env, token: string | undefined | null): boolean {
  return Boolean(env.ADMIN_TOKEN) && typeof token === "string" && timingSafeEqual(token.trim(), env.ADMIN_TOKEN!);
}

export function bearerToken(header: string | undefined | null): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(.+)$/i.exec(header.trim());
  return m ? m[1]!.trim() : null;
}

export async function createSession(c: Context<{ Bindings: Env }>): Promise<void> {
  const expires = Date.now() + SESSION_DAYS * 86_400_000;
  const payload = String(expires);
  setCookie(c, SESSION_COOKIE, `${payload}.${await sign(c.env, payload)}`, {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/",
    maxAge: SESSION_DAYS * 86_400,
  });
}

export function clearSession(c: Context<{ Bindings: Env }>): void {
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true });
}

export async function validSession(c: Context<{ Bindings: Env }>): Promise<boolean> {
  const cookie = getCookie(c, SESSION_COOKIE);
  if (!cookie || !c.env.ADMIN_TOKEN) return false;
  const [payload, sig] = cookie.split(".", 2);
  if (!payload || !sig || Number(payload) < Date.now()) return false;
  return timingSafeEqual(await sign(c.env, payload), sig);
}

/** Guard for the read/admin API: Bearer token or dashboard session. */
export const requireAdmin: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  if (!c.env.ADMIN_TOKEN) return c.json({ error: "ADMIN_TOKEN is not configured" }, 503);
  if (checkToken(c.env, bearerToken(c.req.header("authorization")))) return next();
  if (await validSession(c)) return next();
  return c.json({ error: "unauthorized" }, 401);
};

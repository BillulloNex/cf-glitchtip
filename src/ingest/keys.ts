/**
 * DSN public key -> project resolution, with a small per-isolate cache.
 * Keys are public by design (they ship in browser bundles) and only grant ingest.
 */
import type { Env } from "../env";

interface CachedKey {
  /** null = unknown/revoked key (negative cache). */
  projectId: number | null;
  expires: number;
}

const cache = new Map<string, CachedKey>();
const TTL_MS = 60_000;
const NEGATIVE_TTL_MS = 10_000;
const KEY_RE = /^[0-9a-f]{32}$/i;

export async function projectForKey(env: Env, publicKey: string | null): Promise<number | null> {
  if (!publicKey || !KEY_RE.test(publicKey)) return null;
  const key = publicKey.toLowerCase();
  const now = Date.now();
  const hit = cache.get(key);
  if (hit && hit.expires > now) return hit.projectId;
  const row = await env.DB.prepare(
    `SELECT k.project_id AS project_id FROM project_keys k JOIN projects p ON p.id = k.project_id
     WHERE k.public_key = ? AND k.revoked_at IS NULL`,
  )
    .bind(key)
    .first<{ project_id: number }>();
  if (cache.size > 2000) cache.clear();
  const projectId = row ? row.project_id : null;
  cache.set(key, { projectId, expires: now + (row ? TTL_MS : NEGATIVE_TTL_MS) });
  return projectId;
}

export function forgetKey(publicKey: string): void {
  cache.delete(publicKey.toLowerCase());
}

/** Parses `Sentry sentry_key=abc, sentry_version=7, ...` (X-Sentry-Auth or Authorization). */
export function keyFromSentryAuth(header: string | null | undefined): string | null {
  if (!header) return null;
  const m = /sentry_key\s*=\s*([^,\s]+)/i.exec(header);
  return m ? m[1]!.trim() : null;
}

/** Extracts the public key from a DSN string like https://<key>@host/<project>. */
export function keyFromDsn(dsn: unknown): string | null {
  if (typeof dsn !== "string") return null;
  try {
    const u = new URL(dsn);
    return u.username || null;
  } catch {
    return null;
  }
}

/**
 * Key for OTLP / generic clients: Bearer <key>, Basic base64(<key>:<anything>) or
 * base64(<anything>:<key>), X-Sentry-Auth, or ?sentry_key=.
 */
export function keyFromGenericAuth(headers: Headers, url: URL): string | null {
  const auth = headers.get("authorization");
  if (auth) {
    const [scheme, value] = auth.split(/\s+/, 2);
    if (scheme?.toLowerCase() === "bearer" && value) return value.trim();
    if (scheme?.toLowerCase() === "basic" && value) {
      try {
        const decoded = atob(value.trim());
        const [a, b] = decoded.split(":", 2);
        if (a && KEY_RE.test(a)) return a;
        if (b && KEY_RE.test(b)) return b;
      } catch {
        // fall through
      }
    }
    const fromSentry = keyFromSentryAuth(auth);
    if (fromSentry) return fromSentry;
  }
  return keyFromSentryAuth(headers.get("x-sentry-auth")) ?? url.searchParams.get("sentry_key");
}

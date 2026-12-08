const enc = new TextEncoder();

export async function sha256Hex(data: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(data));
  return toHex(new Uint8Array(digest));
}

export function toHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i]!.toString(16).padStart(2, "0");
  return out;
}

export function randomHex(bytes = 16): string {
  return toHex(crypto.getRandomValues(new Uint8Array(bytes)));
}

export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** UTC day string YYYY-MM-DD for a unix ms timestamp. */
export function utcDay(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function msUntilNextUtcDay(ms: number): number {
  const d = new Date(ms);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return next - ms;
}

/** Truncates a string to max UTF-16 code units, marking the cut. */
export function truncate(s: string, max: number): string {
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(0, max - 15))}…[truncated]`;
}

/**
 * Parses a time window like "24h", "7d", "30m", an ISO date or unix ms/seconds into unix ms.
 * Returns fallback when empty or invalid.
 */
export function parseSince(v: string | undefined | null, fallback: number, now = Date.now()): number {
  if (v === undefined || v === null || v === "") return fallback;
  const m = /^(\d+(?:\.\d+)?)\s*([smhdw])$/i.exec(v.trim());
  if (m) {
    const n = Number(m[1]);
    const unit = { s: 1e3, m: 6e4, h: 36e5, d: 864e5, w: 6048e5 }[m[2]!.toLowerCase() as "s"]!;
    return now - n * unit;
  }
  if (/^\d+$/.test(v)) {
    const n = Number(v);
    return n < 1e12 ? n * 1000 : n;
  }
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : fallback;
}

/** Normalizes Sentry/OTLP timestamps (seconds float, ms, ns bigint-ish, ISO string) to unix ms. */
export function toMs(v: unknown, fallback: number): number {
  if (typeof v === "number" && Number.isFinite(v)) {
    if (v > 1e17) return Math.floor(v / 1e6); // ns
    if (v > 1e14) return Math.floor(v / 1e3); // us
    if (v > 1e11) return Math.floor(v); // ms
    return Math.floor(v * 1000); // seconds
  }
  if (typeof v === "string" && v) {
    if (/^\d+(\.\d+)?$/.test(v)) return toMs(Number(v), fallback);
    const t = Date.parse(v);
    if (Number.isFinite(t)) return t;
  }
  return fallback;
}

export function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

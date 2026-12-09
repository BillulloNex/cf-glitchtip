function trim(n: number, digits: number): string {
  return n.toFixed(digits).replace(/\.0+$/, "").replace(/(\.\d*?)0+$/, "$1");
}

export function compact(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "–";
  const a = Math.abs(n);
  if (a < 1000) return Number.isInteger(n) ? String(n) : trim(n, 1);
  if (a < 1e6) return `${trim(n / 1e3, a < 1e4 ? 1 : 0)}k`;
  if (a < 1e9) return `${trim(n / 1e6, a < 1e7 ? 1 : 0)}M`;
  return `${trim(n / 1e9, 1)}B`;
}

export function full(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "–";
  return n.toLocaleString("en-US");
}

export function bytes(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "–";
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${trim(n / 1024, 1)} KB`;
  if (n < 1024 ** 3) return `${trim(n / 1024 ** 2, 1)} MB`;
  return `${trim(n / 1024 ** 3, 2)} GB`;
}

export function iso(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "";
  return new Date(ms).toISOString();
}

export function relative(ms: number | null | undefined, now = Date.now()): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "–";
  const d = now - ms;
  const a = Math.abs(d);
  const s = Math.round(a / 1000);
  let out: string;
  if (s < 45) return d >= 0 ? "just now" : "in a moment";
  if (s < 3600) out = `${Math.max(1, Math.round(s / 60))}m`;
  else if (s < 86400) out = `${Math.round(s / 3600)}h`;
  else if (s < 86400 * 45) out = `${Math.round(s / 86400)}d`;
  else if (s < 86400 * 365) out = `${Math.round(s / (86400 * 30))}mo`;
  else out = `${trim(s / (86400 * 365), 1)}y`;
  return d >= 0 ? `${out} ago` : `in ${out}`;
}

const pad = (n: number, w = 2) => String(n).padStart(w, "0");

export function clock(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

export function dateTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Feed timestamp: "14:02:11" today, "Dec 07 14:02" before that (local time). */
export function feedTime(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  const t = new Date(now);
  if (d.getFullYear() === t.getFullYear() && d.getMonth() === t.getMonth() && d.getDate() === t.getDate()) {
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }
  return `${MONTHS[d.getMonth()]} ${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function pretty(v: unknown): string {
  try {
    return JSON.stringify(v, null, 2) ?? String(v);
  } catch {
    return String(v);
  }
}

export function normalizeLevel(l: string | null | undefined): string {
  const s = (l ?? "").toLowerCase();
  if (s === "warning") return "warn";
  if (s === "critical") return "fatal";
  return s || "info";
}

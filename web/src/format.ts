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

export function megabytes(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return "–";
  return `${trim(n / 1024 ** 2, n < 1024 ** 2 * 10 ? 2 : 1)} MB`;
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

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];

/** "2026-12-08" -> "DEC 08" */
export function shortDay(day: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) return day;
  return `${MONTHS[Number(m[2]) - 1] ?? m[2]} ${m[3]}`;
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

export const PROJECT_COLORS = [
  "#3b82f6",
  "#f97316",
  "#22c55e",
  "#a855f7",
  "#ec4899",
  "#06b6d4",
  "#eab308",
  "#f43f5e",
  "#84cc16",
  "#8b5cf6",
  "#14b8a6",
  "#94a3b8",
];

export function colorAt(i: number): string {
  return PROJECT_COLORS[i % PROJECT_COLORS.length] ?? "#94a3b8";
}

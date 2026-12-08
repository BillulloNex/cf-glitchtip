/** Shapes stored events for the API and renders compact text for agents (MCP). */
import type { EventRow, IssueRow, LogRowOut } from "./queries";

type Json = Record<string, any>;

export interface FrameView {
  file: string;
  function: string;
  line: number | null;
  col: number | null;
  inApp: boolean;
  context: string | null;
  pre: string[];
  post: string[];
}

export interface ExceptionView {
  type: string;
  value: string;
  mechanism: string | null;
  handled: boolean | null;
  frames: FrameView[];
}

export interface BreadcrumbView {
  timestamp: number | null;
  type: string | null;
  category: string | null;
  level: string | null;
  message: string | null;
  data: Json | null;
}

export interface EventDetail {
  id: string;
  issueId: string;
  projectId: number;
  timestamp: number;
  level: string | null;
  platform: string | null;
  environment: string | null;
  release: string | null;
  title: string | null;
  culprit: string | null;
  message: string | null;
  exceptions: ExceptionView[];
  breadcrumbs: BreadcrumbView[];
  tags: Record<string, string>;
  user: Json | null;
  request: Json | null;
  contexts: Json | null;
  extra: Json | null;
  sdk: Json | null;
  raw: Json;
}

function tsMs(v: unknown): number | null {
  if (typeof v === "number") return v > 1e11 ? v : Math.round(v * 1000);
  if (typeof v === "string") {
    const n = Date.parse(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function eventDetail(row: EventRow): EventDetail {
  let data: Json = {};
  try {
    data = JSON.parse(row.data);
  } catch {
    data = {};
  }
  const exValues: Json[] = Array.isArray(data.exception) ? data.exception : (data.exception?.values ?? []);
  const exceptions: ExceptionView[] = exValues.map((ex) => ({
    type: String(ex.type ?? "Error"),
    value: String(ex.value ?? ""),
    mechanism: ex.mechanism?.type ?? null,
    handled: typeof ex.mechanism?.handled === "boolean" ? ex.mechanism.handled : null,
    frames: ((ex.stacktrace?.frames ?? []) as Json[]).map((f) => ({
      file: String(f.filename ?? f.abs_path ?? f.module ?? "?"),
      function: String(f.function ?? "?"),
      line: typeof f.lineno === "number" ? f.lineno : null,
      col: typeof f.colno === "number" ? f.colno : null,
      inApp: f.in_app === true,
      context: typeof f.context_line === "string" ? f.context_line : null,
      pre: Array.isArray(f.pre_context) ? f.pre_context.map(String) : [],
      post: Array.isArray(f.post_context) ? f.post_context.map(String) : [],
    })),
  }));
  const bcRaw: Json[] = Array.isArray(data.breadcrumbs) ? data.breadcrumbs : (data.breadcrumbs?.values ?? []);
  const breadcrumbs: BreadcrumbView[] = bcRaw.map((b) => ({
    timestamp: tsMs(b.timestamp),
    type: b.type ?? null,
    category: b.category ?? null,
    level: b.level ?? null,
    message: typeof b.message === "string" ? b.message : null,
    data: b.data && typeof b.data === "object" ? b.data : null,
  }));
  let tags: Record<string, string> = {};
  try {
    tags = row.tags ? JSON.parse(row.tags) : {};
  } catch {
    tags = {};
  }
  const le = data.logentry ?? (typeof data.message === "object" ? data.message : null);
  const message = le ? (le.formatted ?? le.message ?? null) : typeof data.message === "string" ? data.message : null;
  return {
    id: row.id,
    issueId: row.issue_id,
    projectId: row.project_id,
    timestamp: row.timestamp,
    level: row.level,
    platform: row.platform,
    environment: row.environment,
    release: row.release,
    title: row.title,
    culprit: row.culprit,
    message,
    exceptions,
    breadcrumbs,
    tags,
    user: data.user ?? null,
    request: data.request ?? null,
    contexts: data.contexts ?? null,
    extra: data.extra ?? null,
    sdk: data.sdk ?? null,
    raw: data,
  };
}

// ------------------------------------------------------------------ compact text for agents

export function iso(ms: number | null | undefined): string {
  return ms ? new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z") : "-";
}

export function ago(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

export function issueLine(i: IssueRow, projectName?: string): string {
  const parts = [
    `${i.id}`,
    `[${i.status}${i.regressed_at && i.status === "unresolved" ? ",regressed" : ""}]`,
    projectName ? `${projectName}` : `project:${i.project_id}`,
    `${i.level ?? "error"}`,
    `x${i.count}`,
    `last ${ago(i.last_seen)}`,
    `first ${ago(i.first_seen)}`,
  ];
  return `${parts.join(" ")}\n    ${i.title}${i.culprit ? `\n    at ${i.culprit}` : ""}`;
}

function oneLine(s: string, max = 300): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

export function eventText(d: EventDetail, opts: { maxFrames?: number; maxBreadcrumbs?: number } = {}): string {
  const maxFrames = opts.maxFrames ?? 30;
  const maxCrumbs = opts.maxBreadcrumbs ?? 20;
  const out: string[] = [];
  out.push(`event ${d.id} at ${iso(d.timestamp)} level=${d.level ?? "-"} platform=${d.platform ?? "-"}`);
  const meta = [
    d.environment && `env=${d.environment}`,
    d.release && `release=${d.release}`,
    d.request?.url && `url=${d.request.method ? `${d.request.method} ` : ""}${d.request.url}`,
    d.user && `user=${oneLine(JSON.stringify(d.user), 120)}`,
  ].filter(Boolean);
  if (meta.length) out.push(meta.join(" "));
  if (d.message && d.exceptions.length === 0) out.push(`message: ${oneLine(d.message, 2000)}`);

  // Most recent exception last in Sentry order; print outermost first like Python tracebacks.
  for (const ex of d.exceptions) {
    out.push("");
    out.push(`${ex.type}: ${oneLine(ex.value, 1000)}${ex.mechanism ? `  (mechanism=${ex.mechanism}${ex.handled === false ? ", unhandled" : ""})` : ""}`);
    const frames = ex.frames;
    const anyInApp = frames.some((f) => f.inApp);
    // Show the crash end of the stack (frames are oldest first), collapsing library frames.
    const shown = frames.slice(-maxFrames);
    if (frames.length > shown.length) out.push(`  … ${frames.length - shown.length} older frames`);
    let skipped = 0;
    for (const f of shown) {
      if (anyInApp && !f.inApp) {
        skipped++;
        continue;
      }
      if (skipped) {
        out.push(`  … ${skipped} library frames`);
        skipped = 0;
      }
      out.push(`  at ${f.function} (${f.file}${f.line ? `:${f.line}${f.col ? `:${f.col}` : ""}` : ""})${f.inApp ? "" : " [lib]"}`);
      if (f.context) out.push(`     > ${oneLine(f.context, 200)}`);
    }
    if (skipped) out.push(`  … ${skipped} library frames`);
  }

  const crumbs = d.breadcrumbs.slice(-maxCrumbs);
  if (crumbs.length) {
    out.push("");
    out.push(`breadcrumbs (last ${crumbs.length} of ${d.breadcrumbs.length}):`);
    for (const b of crumbs) {
      const what = b.message ?? (b.data ? oneLine(JSON.stringify(b.data), 200) : "");
      out.push(`  ${b.timestamp ? iso(b.timestamp).slice(11) : "-"} ${b.level ?? ""} ${b.category ?? b.type ?? ""} ${oneLine(what, 240)}`.replace(/\s+/g, " "));
    }
  }
  const tagEntries = Object.entries(d.tags);
  if (tagEntries.length) {
    out.push("");
    out.push(`tags: ${tagEntries.map(([k, v]) => `${k}=${v}`).join(" ")}`);
  }
  const rt = d.contexts?.runtime;
  const br = d.contexts?.browser;
  const os = d.contexts?.os;
  const ctx = [
    rt && `runtime=${rt.name ?? ""} ${rt.version ?? ""}`,
    br && `browser=${br.name ?? ""} ${br.version ?? ""}`,
    os && `os=${os.name ?? ""} ${os.version ?? ""}`,
    d.sdk && `sdk=${d.sdk.name ?? ""}/${d.sdk.version ?? ""}`,
  ].filter(Boolean);
  if (ctx.length) out.push(`context: ${ctx.join(" | ")}`);
  if (d.extra && Object.keys(d.extra).length) out.push(`extra: ${oneLine(JSON.stringify(d.extra), 800)}`);
  return out.join("\n");
}

export function logLine(l: LogRowOut, projectName?: string): string {
  const where = projectName ?? `project:${l.project_id}`;
  let attrs = "";
  if (l.attributes) {
    try {
      const a = JSON.parse(l.attributes) as Record<string, unknown>;
      const interesting = Object.entries(a).filter(
        ([k]) => !k.startsWith("sentry.") && !k.startsWith("resource.") && k !== "otel.scope.name" && k !== "server.address",
      );
      if (interesting.length) attrs = ` {${oneLine(interesting.map(([k, v]) => `${k}=${typeof v === "string" ? v : JSON.stringify(v)}`).join(", "), 300)}}`;
    } catch {
      // ignore
    }
  }
  return `${iso(l.timestamp)} ${l.level.toUpperCase().padEnd(5)} ${where}${l.logger ? ` ${l.logger}` : ""}: ${oneLine(l.message, 1000)}${attrs}${l.trace_id ? ` trace=${l.trace_id.slice(0, 16)}` : ""}`;
}

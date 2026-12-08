/**
 * Sentry error/message event -> normalized row for the events/issues tables.
 * Large fields are truncated so a single event stays well under D1 row limits.
 */
import { randomHex, toMs, truncate } from "../lib/util";
import { exceptionValues, fingerprintOf, framesOf, issueIdFor, messageOf, type Frame } from "./grouping";

type Json = Record<string, any>;

export const MAX_EVENT_JSON = 256 * 1024;
const MAX_STRING = 8 * 1024;
const MAX_ARRAY = 200;
const MAX_DEPTH = 12;
const MAX_BREADCRUMBS = 100;
const MAX_FRAMES = 100;

export interface NormalizedEvent {
  id: string;
  projectId: number;
  issueId: string;
  fingerprint: string;
  timestamp: number;
  receivedAt: number;
  level: string;
  platform: string | null;
  environment: string | null;
  release: string | null;
  title: string;
  culprit: string | null;
  type: string | null;
  value: string | null;
  user: string | null;
  url: string | null;
  tags: Record<string, string>;
  data: string;
  /** Number of fields cut by truncation (0 if untouched). */
  truncated: number;
}

/** Deep-truncates strings, arrays and nesting depth. Mutates nothing; returns a new value. */
export function trimValue(v: unknown, stats: { cut: number }, depth = 0): unknown {
  if (typeof v === "string") {
    if (v.length > MAX_STRING) {
      stats.cut++;
      return truncate(v, MAX_STRING);
    }
    return v;
  }
  if (v === null || typeof v !== "object") return v;
  if (depth >= MAX_DEPTH) {
    stats.cut++;
    return "[depth limit]";
  }
  if (Array.isArray(v)) {
    const arr = v.length > MAX_ARRAY ? (stats.cut++, v.slice(-MAX_ARRAY)) : v;
    return arr.map((x) => trimValue(x, stats, depth + 1));
  }
  const out: Json = {};
  for (const [k, x] of Object.entries(v as Json)) out[k] = trimValue(x, stats, depth + 1);
  return out;
}

function normalizeTags(tags: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (Array.isArray(tags)) {
    for (const t of tags) {
      if (Array.isArray(t) && t.length >= 2) out[String(t[0]).slice(0, 200)] = String(t[1]).slice(0, 200);
    }
  } else if (tags && typeof tags === "object") {
    for (const [k, v] of Object.entries(tags as Json)) {
      if (v !== null && v !== undefined) out[k.slice(0, 200)] = String(typeof v === "object" ? JSON.stringify(v) : v).slice(0, 200);
    }
  }
  return out;
}

function userString(user: unknown): string | null {
  if (!user || typeof user !== "object") return null;
  const u = user as Json;
  const parts = [u.id, u.email, u.username, u.ip_address].filter((x) => x !== undefined && x !== null && x !== "");
  if (parts.length === 0) return null;
  return parts.map(String).join(" ").slice(0, 300);
}

function firstLine(s: string): string {
  const line = s.split("\n").find((l) => l.trim()) ?? s;
  return line.trim();
}

function culpritFrame(frames: Frame[]): Frame | undefined {
  for (let i = frames.length - 1; i >= 0; i--) if (frames[i]!.in_app) return frames[i];
  return frames[frames.length - 1];
}

/** Breadcrumbs may be an array or { values: [...] }; keep only the most recent ones. */
function trimBreadcrumbs(event: Json): void {
  const bc = event.breadcrumbs;
  const values: unknown[] | undefined = Array.isArray(bc) ? bc : Array.isArray(bc?.values) ? bc.values : undefined;
  if (!values) return;
  event.breadcrumbs = { values: values.slice(-MAX_BREADCRUMBS) };
}

function trimFrames(event: Json): void {
  for (const ex of exceptionValues(event) as Json[]) {
    const frames = ex.stacktrace?.frames;
    if (Array.isArray(frames) && frames.length > MAX_FRAMES) {
      ex.stacktrace.frames = [...frames.slice(0, 10), ...frames.slice(-(MAX_FRAMES - 10))];
    }
  }
}

/** Shrinks an event until its JSON fits MAX_EVENT_JSON, dropping the least useful parts first. */
function fit(event: Json): string {
  let json = JSON.stringify(event);
  if (json.length <= MAX_EVENT_JSON) return json;
  const droppers: ((e: Json) => void)[] = [
    (e) => delete e.modules,
    (e) => delete e.debug_meta,
    (e) => delete e.extra,
    (e) => {
      for (const ex of exceptionValues(e) as Json[])
        for (const f of ex.stacktrace?.frames ?? []) {
          delete f.vars;
          delete f.pre_context;
          delete f.post_context;
        }
    },
    (e) => delete e.threads,
    (e) => {
      if (e.breadcrumbs?.values) e.breadcrumbs.values = e.breadcrumbs.values.slice(-20);
    },
    (e) => delete e.contexts,
    (e) => {
      if (e.request) e.request = { url: e.request.url, method: e.request.method };
    },
    (e) => delete e.breadcrumbs,
  ];
  for (const drop of droppers) {
    drop(event);
    json = JSON.stringify(event);
    if (json.length <= MAX_EVENT_JSON) return json;
  }
  // Last resort: keep only the essentials.
  const minimal = {
    event_id: event.event_id,
    timestamp: event.timestamp,
    level: event.level,
    platform: event.platform,
    message: truncate(messageOf(event), 4000),
    exception: event.exception,
    _beelogs: { truncated: "event exceeded size limit; most fields dropped" },
  };
  json = JSON.stringify(minimal);
  return json.length <= MAX_EVENT_JSON ? json : JSON.stringify({ ...minimal, exception: undefined });
}

export async function normalizeEvent(raw: Json, projectId: number, receivedAt: number): Promise<NormalizedEvent> {
  const stats = { cut: 0 };
  const event = trimValue(raw, stats) as Json;
  trimBreadcrumbs(event);
  trimFrames(event);

  const id =
    typeof event.event_id === "string" && /^[0-9a-f-]{32,36}$/i.test(event.event_id)
      ? event.event_id.replace(/-/g, "").toLowerCase()
      : randomHex(16);
  event.event_id = id;

  const fingerprint = await fingerprintOf(event);
  const issueId = await issueIdFor(projectId, fingerprint);

  const values = exceptionValues(event);
  const main = values[values.length - 1];
  const message = messageOf(event);
  let title: string;
  let type: string | null = null;
  let value: string | null = null;
  if (main) {
    type = main.type || "Error";
    value = main.value ? firstLine(String(main.value)) : null;
    title = value ? `${type}: ${value}` : type;
  } else {
    title = firstLine(message) || (event.transaction ? `<no message> ${event.transaction}` : "<no message>");
  }

  let culprit: string | null = typeof event.transaction === "string" && event.transaction ? event.transaction : null;
  if (!culprit && main) {
    const f = culpritFrame(framesOf(main));
    if (f) culprit = `${f.module || f.filename || f.abs_path || "?"} in ${f.function || "?"}`;
  }
  if (!culprit && typeof event.culprit === "string") culprit = event.culprit;

  const levelRaw = typeof event.level === "string" ? event.level.toLowerCase() : main ? "error" : "info";
  const level = levelRaw === "warn" ? "warning" : levelRaw;
  const tags = normalizeTags(event.tags);
  const url = typeof event.request?.url === "string" ? event.request.url.slice(0, 1000) : null;

  return {
    id,
    projectId,
    issueId,
    fingerprint,
    timestamp: toMs(event.timestamp, receivedAt),
    receivedAt,
    level,
    platform: typeof event.platform === "string" ? event.platform : null,
    environment: typeof event.environment === "string" ? event.environment.slice(0, 200) : null,
    release: typeof event.release === "string" ? event.release.slice(0, 200) : null,
    title: truncate(title, 500),
    culprit: culprit ? truncate(culprit, 500) : null,
    type: type ? truncate(type, 200) : null,
    value: value ? truncate(value, 1000) : null,
    user: userString(event.user),
    url,
    tags,
    data: fit(event),
    truncated: stats.cut,
  };
}

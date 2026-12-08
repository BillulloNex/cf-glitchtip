/**
 * Log records: Sentry `log` envelope items and OTLP logs -> rows for the logs table.
 * Binary-looking bodies are dropped (counted as dropped_items.binary).
 */
import type { OtlpResourceLogs } from "../otlp/logs";
import { toMs, truncate } from "../lib/util";

type Json = Record<string, any>;

export const MAX_LOG_MESSAGE = 8 * 1024;
const MAX_ATTR_JSON = 8 * 1024;

export interface LogRow {
  projectId: number;
  timestamp: number;
  level: string;
  severity: number | null;
  message: string;
  source: "sentry" | "otlp";
  logger: string | null;
  traceId: string | null;
  environment: string | null;
  release: string | null;
  attributes: string | null;
}

export interface LogBatch {
  rows: LogRow[];
  dropped: Record<string, number>;
}

/**
 * True if a string looks like binary data rather than text: NUL bytes, many control characters,
 * or many U+FFFD replacement characters (what invalid UTF-8 decodes to).
 */
export function looksBinary(s: string): boolean {
  if (s.length === 0) return false;
  if (s.includes("\u0000")) return true;
  const sample = s.length > 4096 ? s.slice(0, 4096) : s;
  let bad = 0;
  for (let i = 0; i < sample.length; i++) {
    const c = sample.charCodeAt(i);
    if ((c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d && c !== 0x1b) || c === 0xfffd || c === 0x7f) bad++;
  }
  return bad / sample.length > 0.05;
}

const LEVELS = ["trace", "debug", "info", "warn", "error", "fatal"] as const;

export function normalizeLogLevel(level: unknown, severity?: number): string {
  if (typeof level === "string" && level) {
    const l = level.toLowerCase();
    if (l === "warning") return "warn";
    if (l === "critical" || l === "emergency" || l === "alert" || l === "panic") return "fatal";
    if (l === "err") return "error";
    if (l === "notice" || l === "information" || l === "informational") return "info";
    if (l === "verbose") return "debug";
    if ((LEVELS as readonly string[]).includes(l)) return l;
  }
  if (severity && severity > 0) {
    if (severity <= 4) return "trace";
    if (severity <= 8) return "debug";
    if (severity <= 12) return "info";
    if (severity <= 16) return "warn";
    if (severity <= 20) return "error";
    return "fatal";
  }
  return "info";
}

function attrJson(attrs: Json): string | null {
  const keys = Object.keys(attrs);
  if (keys.length === 0) return null;
  let s = JSON.stringify(attrs);
  if (s.length <= MAX_ATTR_JSON) return s;
  const out: Json = {};
  for (const k of keys) {
    const v = attrs[k];
    out[k] = typeof v === "string" ? truncate(v, 512) : v;
  }
  s = JSON.stringify(out);
  return s.length <= MAX_ATTR_JSON ? s : JSON.stringify({ _truncated: `attributes exceeded ${MAX_ATTR_JSON} bytes` });
}

function str(v: unknown): string | null {
  return typeof v === "string" && v ? v.slice(0, 200) : null;
}

/** Sentry log attributes are { key: { value, type } }; flatten to { key: value }. */
function flattenSentryAttrs(attrs: unknown): Json {
  const out: Json = {};
  if (!attrs || typeof attrs !== "object") return out;
  for (const [k, v] of Object.entries(attrs as Json)) {
    out[k] = v && typeof v === "object" && "value" in v ? (v as Json).value : v;
  }
  return out;
}

function bodyToString(body: unknown): string {
  if (typeof body === "string") return body;
  if (body === null || body === undefined) return "";
  return JSON.stringify(body);
}

/** A Sentry `log` item payload: { items: [{ timestamp, level, body, trace_id, severity_number, attributes }] }. */
export function sentryLogRows(
  payload: Json,
  projectId: number,
  receivedAt: number,
  envHeaders: Json,
  out: LogBatch,
): void {
  const items: unknown[] = Array.isArray(payload.items) ? payload.items : [];
  for (const it of items) {
    if (!it || typeof it !== "object") {
      bump(out.dropped, "dropped_items.invalid_log");
      continue;
    }
    const rec = it as Json;
    const message = bodyToString(rec.body);
    if (looksBinary(message)) {
      bump(out.dropped, "dropped_items.binary");
      continue;
    }
    const attrs = flattenSentryAttrs(rec.attributes);
    const environment = str(attrs["sentry.environment"]) ?? str(envHeaders.trace?.environment);
    const release = str(attrs["sentry.release"]) ?? str(envHeaders.trace?.release);
    const logger = str(attrs["logger.name"]) ?? str(attrs["sentry.origin"]) ?? str(attrs["sentry.sdk.name"]);
    const severity = typeof rec.severity_number === "number" ? rec.severity_number : null;
    out.rows.push({
      projectId,
      timestamp: toMs(rec.timestamp, receivedAt),
      level: normalizeLogLevel(rec.level, severity ?? undefined),
      severity,
      message: truncate(message, MAX_LOG_MESSAGE),
      source: "sentry",
      logger,
      traceId: str(rec.trace_id),
      environment,
      release,
      attributes: attrJson(attrs),
    });
  }
}

export function otlpLogRows(resourceLogs: OtlpResourceLogs[], projectId: number, receivedAt: number, out: LogBatch): void {
  for (const rl of resourceLogs) {
    const res = rl.resource;
    const service = str(res["service.name"]);
    const environment = str(res["deployment.environment.name"]) ?? str(res["deployment.environment"]);
    const release = str(res["service.version"]);
    for (const sl of rl.scopeLogs) {
      for (const r of sl.logRecords) {
        if (r.bodyIsBytes) {
          bump(out.dropped, "dropped_items.binary");
          continue;
        }
        const message = bodyToString(r.body);
        if (looksBinary(message)) {
          bump(out.dropped, "dropped_items.binary");
          continue;
        }
        const ns = r.timeUnixNano || r.observedTimeUnixNano;
        const attributes: Json = { ...r.attributes };
        for (const [k, v] of Object.entries(res)) {
          if (k !== "service.name" && k !== "service.version" && !(k in attributes)) attributes[`resource.${k}`] = v;
        }
        if (sl.scope.name) attributes["otel.scope.name"] = sl.scope.name;
        if (r.eventName) attributes["event.name"] = r.eventName;
        out.rows.push({
          projectId,
          timestamp: ns > 0n ? Number(ns / 1_000_000n) : receivedAt,
          level: normalizeLogLevel(r.severityText, r.severityNumber),
          severity: r.severityNumber || null,
          message: truncate(message, MAX_LOG_MESSAGE),
          source: "otlp",
          logger: service ?? (sl.scope.name || null),
          traceId: r.traceId || null,
          environment,
          release,
          attributes: attrJson(attributes),
        });
      }
    }
  }
}

export function bump(m: Record<string, number>, key: string, n = 1): void {
  m[key] = (m[key] ?? 0) + n;
}

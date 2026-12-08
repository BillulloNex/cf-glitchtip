import type { ProjectLimiter } from "./limiter";

/** Queue message: one accepted ingest request. */
export interface IngestMessage {
  kind: "envelope" | "otlp-logs";
  projectId: number;
  receivedAt: number;
  /** R2 key of the archived raw body (may be absent when archiving was skipped). */
  key: string | null;
  /** Kept items inline (envelope text, or OTLP JSON) when small enough for a queue message. */
  inline?: string;
  /** OTLP only: content type of the archived body. */
  contentType?: string;
  /** Client info for debugging (sdk name/version). */
  client?: string;
}

export interface Env {
  DB: D1Database;
  RAW: R2Bucket;
  INGEST_QUEUE: Queue<IngestMessage>;
  LIMITER: DurableObjectNamespace<ProjectLimiter>;
  ASSETS?: Fetcher;

  PUBLIC_URL?: string;
  LOG_RETENTION_DAYS?: string;
  EVENT_RETENTION_DAYS?: string;
  MAX_BODY_BYTES?: string;
  MAX_DECOMPRESSED_BYTES?: string;
  /** "true" archives every accepted envelope to R2, not only those with events/logs. */
  ARCHIVE_ALL?: string;

  /** Secret: admin token for the dashboard, API and MCP. */
  ADMIN_TOKEN?: string;
}

export function intVar(v: string | undefined, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export function publicUrl(env: Env): string {
  return (env.PUBLIC_URL ?? "https://logs.beenex.company").replace(/\/+$/, "");
}

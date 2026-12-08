/**
 * Sentry-compatible ingest endpoints and the OTLP logs receiver.
 *
 *   POST /api/<projectId>/envelope/   (Sentry envelopes; main path for all modern SDKs)
 *   POST /api/<projectId>/store/      (legacy JSON event)
 *   POST /v1/logs                     (OTLP/HTTP logs, JSON or protobuf)
 *
 * Steps: authenticate the DSN key -> isolate-local block check -> read body with a size cap ->
 * decompress with a size cap -> parse and classify items -> ask the project's limiter DO ->
 * archive the raw body in R2 -> enqueue for the consumer -> 200. Everything heavy (normalizing,
 * grouping, D1 writes) happens in the queue consumer.
 */
import type { Context } from "hono";
import { intVar, type Env, type IngestMessage } from "../env";
import { randomHex } from "../lib/util";
import type { AdmitResult } from "../limiter";
import { decodeLogsBody } from "../otlp/logs";
import { classifyEnvelope } from "./classify";
import { BodyTooLargeError, DecompressError, decompressBody } from "./compression";
import { EnvelopeError, envelopeFromStoreEvent, parseEnvelope, serializeEnvelope, type Envelope } from "./envelope";
import { keyFromDsn, keyFromGenericAuth, keyFromSentryAuth, projectForKey } from "./keys";
import { bump, looksBinary } from "./logs";

type C = Context<{ Bindings: Env }>;

/** Max inline payload in a queue message (queue messages are limited to 128 KB). */
const MAX_INLINE = 100_000;
/** How long an isolate remembers that a project is blocked (bounded so limit changes apply fast). */
const MAX_LOCAL_BLOCK_MS = 60_000;

export const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers":
    "content-type, content-encoding, x-sentry-auth, authorization, sentry-trace, baggage, x-requested-with",
  "access-control-expose-headers": "x-sentry-error, x-sentry-rate-limits, retry-after",
  "access-control-max-age": "86400",
};

// ------------------------------------------------------------- isolate-local state

const blockedUntil = new Map<number, { until: number; reason: string }>();
const localDrops = new Map<number, { counts: Record<string, number>; scheduled: boolean }>();

/**
 * Drops decided inside the Worker (blocked in this isolate, too large, invalid) are batched per
 * isolate and sent to the project's limiter at most every 2 s, so a flood costs ~1 DO call per
 * isolate per 2 s instead of one per request.
 */
function noteLocalDrop(c: C, projectId: number, counts: Record<string, number>): void {
  let entry = localDrops.get(projectId);
  if (!entry) {
    entry = { counts: {}, scheduled: false };
    localDrops.set(projectId, entry);
  }
  for (const [k, v] of Object.entries(counts)) bump(entry.counts, k, v);
  if (entry.scheduled) return;
  entry.scheduled = true;
  const e = entry;
  const stub = c.env.LIMITER.get(c.env.LIMITER.idFromName(String(projectId)));
  c.executionCtx.waitUntil(
    new Promise((r) => setTimeout(r, 2_000))
      .then(() => {
        const toSend = e.counts;
        e.counts = {};
        e.scheduled = false;
        return stub.record(projectId, toSend);
      })
      .catch((err) => console.error("record drops failed", err)),
  );
}

// ------------------------------------------------------------- helpers

function sentryError(c: C, status: 400 | 401 | 403 | 413 | 415 | 500 | 503, detail: string): Response {
  return c.json({ detail }, status, { ...CORS_HEADERS, "x-sentry-error": detail });
}

function rateLimited(c: C, retryAfter: number, reason: string): Response {
  const secs = Math.max(1, Math.ceil(retryAfter));
  return c.json({ detail: `rate limited: ${reason}` }, 429, {
    ...CORS_HEADERS,
    "retry-after": String(secs),
    // Empty categories = all; SDKs back off for every data category.
    "x-sentry-rate-limits": `${secs}::project:${reason}`,
    "x-sentry-error": `rate limited: ${reason}`,
  });
}

/** Reads the request body, aborting once it exceeds max bytes. */
async function readCapped(req: Request, max: number): Promise<Uint8Array> {
  const declared = Number(req.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > max) throw new BodyTooLargeError(max);
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      throw new BodyTooLargeError(max);
    }
    chunks.push(value);
  }
  if (chunks.length === 1) return chunks[0]!;
  const out = new Uint8Array(total);
  let off = 0;
  for (const ch of chunks) {
    out.set(ch, off);
    off += ch.byteLength;
  }
  return out;
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function sdkName(sdk: unknown): string | undefined {
  if (!sdk || typeof sdk !== "object") return undefined;
  const s = sdk as { name?: unknown; version?: unknown };
  return typeof s.name === "string" ? `${s.name}/${String(s.version ?? "")}`.slice(0, 100) : undefined;
}

export function rawKey(projectId: number, now: Date, ext: string): string {
  const iso = now.toISOString();
  const [y, m, d, h] = [iso.slice(0, 4), iso.slice(5, 7), iso.slice(8, 10), iso.slice(11, 13)];
  return `raw/${y}/${m}/${d}/${h}/${projectId}/${now.getTime()}-${randomHex(6)}.${ext}`;
}

function limiterFor(env: Env, projectId: number) {
  return env.LIMITER.get(env.LIMITER.idFromName(String(projectId)));
}

function checkLocalBlock(projectId: number): { retryAfter: number; reason: string } | null {
  const b = blockedUntil.get(projectId);
  if (!b) return null;
  const now = Date.now();
  if (b.until <= now) {
    blockedUntil.delete(projectId);
    return null;
  }
  return { retryAfter: (b.until - now) / 1000, reason: b.reason };
}

function rememberBlock(projectId: number, r: AdmitResult): void {
  if (r.ok || !r.retryAfter) return;
  const ms = Math.min(r.retryAfter * 1000, MAX_LOCAL_BLOCK_MS);
  blockedUntil.set(projectId, { until: Date.now() + ms, reason: r.reason ?? "rate_limited" });
}

/** Archives the raw body and enqueues the work. Inline payloads let R2 run in the background. */
async function archiveAndEnqueue(
  c: C,
  projectId: number,
  raw: Uint8Array,
  ext: string,
  message: Omit<IngestMessage, "key" | "receivedAt">,
): Promise<void> {
  const now = new Date();
  const key = rawKey(projectId, now, ext);
  const put = c.env.RAW.put(key, raw, { customMetadata: { projectId: String(projectId) } });
  const msg: IngestMessage = { ...message, projectId, key, receivedAt: now.getTime() };
  if (msg.inline !== undefined) {
    c.executionCtx.waitUntil(put.catch((err) => console.error("raw archive failed", key, err)));
  } else {
    await put;
  }
  await c.env.INGEST_QUEUE.send(msg, { contentType: "json" });
}

// ------------------------------------------------------------- Sentry envelope / store

export async function handleSentryIngest(c: C, mode: "envelope" | "store"): Promise<Response> {
  const pathProject = Number(c.req.param("projectId"));
  if (!Number.isInteger(pathProject) || pathProject <= 0) return sentryError(c, 400, "invalid project id");

  const url = new URL(c.req.url);
  let key =
    keyFromSentryAuth(c.req.header("x-sentry-auth")) ??
    url.searchParams.get("sentry_key") ??
    keyFromSentryAuth(c.req.header("authorization"));

  // Fast path: fail before reading the body when we already know the project is blocked.
  let projectId = key ? await projectForKey(c.env, key) : null;
  if (key && projectId === null) return sentryError(c, 401, "invalid sentry_key");
  if (projectId !== null && projectId !== pathProject) return sentryError(c, 403, "key does not belong to this project");
  if (projectId !== null) {
    const blocked = checkLocalBlock(projectId);
    if (blocked) {
      noteLocalDrop(c, projectId, { [`dropped_requests.${blocked.reason}`]: 1 });
      return rateLimited(c, blocked.retryAfter, blocked.reason);
    }
  }

  const maxBody = intVar(c.env.MAX_BODY_BYTES, 2 * 1024 * 1024);
  const maxDecompressed = intVar(c.env.MAX_DECOMPRESSED_BYTES, 8 * 1024 * 1024);
  let body: Uint8Array;
  let envelope: Envelope;
  try {
    const compressed = await readCapped(c.req.raw, maxBody);
    body = decompressBody(compressed, c.req.header("content-encoding"), maxDecompressed);
    envelope = mode === "envelope" ? parseEnvelope(body) : envelopeFromStoreEvent(body);
  } catch (err) {
    const tooLarge = err instanceof BodyTooLargeError;
    const reason = tooLarge ? "too_large" : "invalid";
    if (projectId !== null) noteLocalDrop(c, projectId, { [`dropped_requests.${reason}`]: 1 });
    if (tooLarge) return sentryError(c, 413, (err as Error).message);
    if (err instanceof DecompressError || err instanceof EnvelopeError) return sentryError(c, 400, err.message);
    console.error("ingest read failed", err);
    return sentryError(c, 400, "could not read request body");
  }

  // Browser SDKs using a tunnel put the DSN in the envelope header instead.
  if (projectId === null) {
    key = keyFromDsn(envelope.headers.dsn);
    projectId = key ? await projectForKey(c.env, key) : null;
    if (projectId === null) return sentryError(c, 401, "missing or invalid sentry_key");
    if (projectId !== pathProject) return sentryError(c, 403, "key does not belong to this project");
  }

  const cls = classifyEnvelope(envelope);
  const admit = await limiterFor(c.env, projectId).admit({
    projectId,
    items: cls.records,
    bytes: body.byteLength,
    counts: cls.counts,
  });
  if (!admit.ok) {
    rememberBlock(projectId, admit);
    return rateLimited(c, admit.retryAfter ?? 60, admit.reason ?? "rate_limited");
  }

  const archiveAll = c.env.ARCHIVE_ALL === "true";
  if (cls.kept.items.length > 0 || archiveAll) {
    const keptText = cls.kept.items.length > 0 ? serializeEnvelope(cls.kept) : null;
    try {
      if (keptText !== null) {
        await archiveAndEnqueue(c, projectId, body, "envelope", {
          kind: "envelope",
          projectId,
          inline: keptText.length <= MAX_INLINE ? keptText : undefined,
          client: sdkName(envelope.headers.sdk),
        });
      } else {
        const now = new Date();
        c.executionCtx.waitUntil(c.env.RAW.put(rawKey(projectId, now, "envelope"), body).catch(() => {}));
      }
    } catch (err) {
      console.error("enqueue failed", err);
      return sentryError(c, 503, "temporarily unavailable");
    }
  }

  return c.json({ id: cls.eventId ?? envelope.headers.event_id ?? randomHex(16) }, 200, CORS_HEADERS);
}

// ------------------------------------------------------------- OTLP logs

function otlpReply(c: C, json: boolean, status: 200 | 400 | 401 | 413 | 415 | 429 | 503, message?: string, headers?: Record<string, string>) {
  if (status === 200 && !json) return c.body(null, 200, { "content-type": "application/x-protobuf" });
  return c.json(status === 200 ? {} : { code: status, message: message ?? "error" }, status, headers);
}

export async function handleOtlpLogs(c: C): Promise<Response> {
  const contentType = (c.req.header("content-type") ?? "application/x-protobuf").toLowerCase();
  const json = contentType.includes("json");
  if (!json && !contentType.includes("protobuf") && !contentType.includes("octet-stream")) {
    return otlpReply(c, json, 415, `unsupported content-type ${contentType}`);
  }
  const key = keyFromGenericAuth(c.req.raw.headers, new URL(c.req.url));
  const projectId = await projectForKey(c.env, key);
  if (projectId === null) {
    return otlpReply(c, json, 401, "missing or invalid key: use Authorization: Bearer <DSN public key>");
  }
  const blocked = checkLocalBlock(projectId);
  if (blocked) {
    noteLocalDrop(c, projectId, { [`dropped_requests.${blocked.reason}`]: 1 });
    const secs = String(Math.max(1, Math.ceil(blocked.retryAfter)));
    return otlpReply(c, json, 429, `rate limited: ${blocked.reason}`, { "retry-after": secs });
  }

  const maxBody = intVar(c.env.MAX_BODY_BYTES, 2 * 1024 * 1024);
  const maxDecompressed = intVar(c.env.MAX_DECOMPRESSED_BYTES, 8 * 1024 * 1024);
  let body: Uint8Array;
  let records = 0;
  const counts: Record<string, number> = {};
  try {
    body = decompressBody(await readCapped(c.req.raw, maxBody), c.req.header("content-encoding"), maxDecompressed);
    const decoded = decodeLogsBody(body, contentType);
    for (const rl of decoded)
      for (const sl of rl.scopeLogs)
        for (const r of sl.logRecords) {
          if (r.bodyIsBytes || (typeof r.body === "string" && looksBinary(r.body))) bump(counts, "dropped_items.binary");
          else records++;
        }
  } catch (err) {
    const tooLarge = err instanceof BodyTooLargeError;
    noteLocalDrop(c, projectId, { [`dropped_requests.${tooLarge ? "too_large" : "invalid"}`]: 1 });
    return otlpReply(c, json, tooLarge ? 413 : 400, (err as Error).message);
  }
  if (records) counts["accepted.logs"] = records;

  const admit = await limiterFor(c.env, projectId).admit({ projectId, items: records, bytes: body.byteLength, counts });
  if (!admit.ok) {
    rememberBlock(projectId, admit);
    const secs = String(Math.max(1, Math.ceil(admit.retryAfter ?? 60)));
    return otlpReply(c, json, 429, `rate limited: ${admit.reason}`, { "retry-after": secs });
  }
  if (records > 0) {
    let inline: string | undefined;
    if (json && body.byteLength <= MAX_INLINE) inline = new TextDecoder().decode(body);
    else if (!json && body.byteLength <= (MAX_INLINE * 3) / 4) inline = toBase64(body);
    try {
      await archiveAndEnqueue(c, projectId, body, json ? "otlp.json" : "otlp.pb", {
        kind: "otlp-logs",
        projectId,
        inline,
        contentType: json ? "application/json" : "application/x-protobuf",
      });
    } catch (err) {
      console.error("enqueue failed", err);
      return otlpReply(c, json, 503, "temporarily unavailable");
    }
  }
  return otlpReply(c, json, 200);
}

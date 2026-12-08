/**
 * Queue consumer: kept envelope items / OTLP logs -> normalized rows -> D1.
 *
 * For each batch:
 *  1. Load each message's payload (inline, or the raw body from R2).
 *  2. Normalize events (grouping, truncation) and log records (binary filter).
 *  3. Skip events whose event_id is already stored (SDK retries), so issue counts stay exact.
 *  4. Write events + issue upserts + logs + counters with D1 batches (each batch is atomic).
 */
import type { Env, IngestMessage } from "../env";
import { utcDay } from "../lib/util";
import { decodeLogsBody } from "../otlp/logs";
import { itemJson, parseEnvelope } from "./envelope";
import { normalizeEvent, type NormalizedEvent } from "./event";
import { bump, otlpLogRows, sentryLogRows, type LogBatch, type LogRow } from "./logs";

export interface Processed {
  events: NormalizedEvent[];
  logs: LogRow[];
  /** counters keyed by project id. */
  counts: Map<number, Record<string, number>>;
}

const encoder = new TextEncoder();

function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function loadBody(env: Env, msg: IngestMessage): Promise<Uint8Array | null> {
  if (msg.inline !== undefined) {
    if (msg.kind === "otlp-logs" && !(msg.contentType ?? "").includes("json")) return fromBase64(msg.inline);
    return encoder.encode(msg.inline);
  }
  if (!msg.key) return null;
  const obj = await env.RAW.get(msg.key);
  if (!obj) {
    console.warn(`raw object missing: ${msg.key}`);
    return null;
  }
  return new Uint8Array(await obj.arrayBuffer());
}

function countsFor(p: Processed, projectId: number): Record<string, number> {
  let c = p.counts.get(projectId);
  if (!c) {
    c = {};
    p.counts.set(projectId, c);
  }
  return c;
}

export async function processMessage(env: Env, msg: IngestMessage, out: Processed): Promise<void> {
  const body = await loadBody(env, msg);
  if (!body) return;
  const counts = countsFor(out, msg.projectId);
  const logs: LogBatch = { rows: out.logs, dropped: counts };

  if (msg.kind === "otlp-logs") {
    const decoded = decodeLogsBody(body, msg.contentType ?? "application/x-protobuf");
    otlpLogRows(decoded, msg.projectId, msg.receivedAt, logs);
    return;
  }

  const envelope = parseEnvelope(body);
  for (const item of envelope.items) {
    if (item.type === "event") {
      const json = itemJson(item);
      if (!json) {
        bump(counts, "dropped_items.invalid_event");
        continue;
      }
      const ev = await normalizeEvent(json, msg.projectId, msg.receivedAt);
      if (ev.truncated > 0) bump(counts, "truncated.events");
      out.events.push(ev);
    } else if (item.type === "log") {
      const json = itemJson(item);
      if (!json) {
        bump(counts, "dropped_items.invalid_log");
        continue;
      }
      sentryLogRows(json, msg.projectId, msg.receivedAt, envelope.headers, logs);
    }
  }
}

// ------------------------------------------------------------------ D1 writes

const INSERT_EVENT = `INSERT OR IGNORE INTO events
  (id, project_id, issue_id, timestamp, received_at, level, platform, environment, release, title, culprit, user, url, tags, data)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

// Column references in DO UPDATE SET read the existing row, so every CASE sees the old status.
const UPSERT_ISSUE = `INSERT INTO issues
  (id, project_id, fingerprint, title, culprit, type, value, level, platform, status, first_seen, last_seen, count,
   last_event_id, first_release, last_release, environment)
  VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 'unresolved', ?10, ?10, 1, ?11, ?12, ?12, ?13)
  ON CONFLICT(id) DO UPDATE SET
    count = count + 1,
    first_seen = MIN(first_seen, excluded.first_seen),
    last_seen = MAX(last_seen, excluded.last_seen),
    last_event_id = CASE WHEN excluded.last_seen >= last_seen THEN excluded.last_event_id ELSE last_event_id END,
    title = CASE WHEN excluded.last_seen >= last_seen THEN excluded.title ELSE title END,
    culprit = CASE WHEN excluded.last_seen >= last_seen THEN COALESCE(excluded.culprit, culprit) ELSE culprit END,
    value = CASE WHEN excluded.last_seen >= last_seen THEN excluded.value ELSE value END,
    level = CASE WHEN excluded.last_seen >= last_seen THEN excluded.level ELSE level END,
    first_release = COALESCE(first_release, excluded.first_release),
    last_release = COALESCE(excluded.last_release, last_release),
    environment = COALESCE(excluded.environment, environment),
    regressed_at = CASE WHEN status = 'resolved' THEN ?14 ELSE regressed_at END,
    status_changed_at = CASE WHEN status = 'resolved' THEN ?14 ELSE status_changed_at END,
    status = CASE WHEN status = 'resolved' THEN 'unresolved' ELSE status END`;

const LOG_COLS = 11;
const LOG_ROWS_PER_STMT = Math.floor(100 / LOG_COLS);
const LOG_INSERT_PREFIX = `INSERT INTO logs
  (project_id, timestamp, level, severity, message, source, logger, trace_id, environment, release, attributes) VALUES `;

const UPSERT_COUNTER = `INSERT INTO counters (project_id, day, metric, value) VALUES (?, ?, ?, ?)
  ON CONFLICT(project_id, day, metric) DO UPDATE SET value = value + excluded.value`;

/** Approximate bytes per D1 batch and statements per batch. */
const MAX_BATCH_BYTES = 900_000;
const MAX_BATCH_STMTS = 80;

interface Sized {
  stmt: D1PreparedStatement;
  size: number;
}

async function runChunked(db: D1Database, groups: Sized[][]): Promise<void> {
  // Groups (e.g. an event + its issue upsert) are never split across batches.
  let batch: D1PreparedStatement[] = [];
  let size = 0;
  for (const group of groups) {
    const gSize = group.reduce((a, s) => a + s.size, 0);
    if (batch.length > 0 && (size + gSize > MAX_BATCH_BYTES || batch.length + group.length > MAX_BATCH_STMTS)) {
      await db.batch(batch);
      batch = [];
      size = 0;
    }
    batch.push(...group.map((s) => s.stmt));
    size += gSize;
  }
  if (batch.length > 0) await db.batch(batch);
}

async function existingEventIds(db: D1Database, ids: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const rows = await db
      .prepare(`SELECT id FROM events WHERE id IN (${chunk.map(() => "?").join(",")})`)
      .bind(...chunk)
      .all<{ id: string }>();
    for (const r of rows.results) found.add(r.id);
  }
  return found;
}

export async function writeProcessed(env: Env, p: Processed, now = Date.now()): Promise<{ events: number; logs: number }> {
  const db = env.DB;
  const groups: Sized[][] = [];

  // Dedupe events within the batch and against the table.
  const byId = new Map<string, NormalizedEvent>();
  for (const e of p.events) if (!byId.has(e.id)) byId.set(e.id, e);
  const existing = byId.size ? await existingEventIds(db, [...byId.keys()]) : new Set<string>();
  const events = [...byId.values()].filter((e) => !existing.has(e.id));
  const dupes = p.events.length - events.length;
  if (dupes > 0) {
    // Attribute duplicates to the first project in the batch that sent them (good enough for a counter).
    for (const e of p.events) if (existing.has(e.id)) bump(countsFor(p, e.projectId), "dropped_items.duplicate_event");
  }

  const insertEvent = db.prepare(INSERT_EVENT);
  const upsertIssue = db.prepare(UPSERT_ISSUE);
  // Oldest first so last_seen/last_event_id end up on the newest event.
  events.sort((a, b) => a.timestamp - b.timestamp);
  for (const e of events) {
    const tags = JSON.stringify(e.tags);
    groups.push([
      {
        stmt: insertEvent.bind(
          e.id, e.projectId, e.issueId, e.timestamp, e.receivedAt, e.level, e.platform, e.environment, e.release,
          e.title, e.culprit, e.user, e.url, tags, e.data,
        ),
        size: e.data.length + tags.length + 1000,
      },
      {
        stmt: upsertIssue.bind(
          e.issueId, e.projectId, e.fingerprint, e.title, e.culprit, e.type, e.value, e.level, e.platform, e.timestamp,
          e.id, e.release, e.environment, now,
        ),
        size: 1500,
      },
    ]);
    bump(countsFor(p, e.projectId), "stored.events");
  }

  for (let i = 0; i < p.logs.length; i += LOG_ROWS_PER_STMT) {
    const rows = p.logs.slice(i, i + LOG_ROWS_PER_STMT);
    const sql = LOG_INSERT_PREFIX + rows.map(() => `(${new Array(LOG_COLS).fill("?").join(",")})`).join(",");
    const params: unknown[] = [];
    let size = 200;
    for (const r of rows) {
      params.push(
        r.projectId, r.timestamp, r.level, r.severity, r.message, r.source, r.logger, r.traceId, r.environment, r.release,
        r.attributes,
      );
      size += r.message.length + (r.attributes?.length ?? 0) + 200;
      bump(countsFor(p, r.projectId), "stored.logs");
    }
    groups.push([{ stmt: db.prepare(sql).bind(...params), size }]);
  }

  // Counters last; they are small. Attributed to the day the batch was processed.
  const day = utcDay(now);
  const counter = db.prepare(UPSERT_COUNTER);
  const counterStmts: Sized[] = [];
  for (const [projectId, counts] of p.counts) {
    for (const [metric, value] of Object.entries(counts)) {
      if (value) counterStmts.push({ stmt: counter.bind(projectId, day, metric, value), size: 200 });
    }
  }
  if (counterStmts.length) groups.push(counterStmts);

  await runChunked(db, groups);
  return { events: events.length, logs: p.logs.length };
}

export async function handleQueue(batch: MessageBatch<IngestMessage>, env: Env): Promise<void> {
  const processed: Processed = { events: [], logs: [], counts: new Map() };
  const good: Message<IngestMessage>[] = [];
  for (const message of batch.messages) {
    try {
      // Process into a scratch result so a failure halfway leaves nothing behind.
      const one: Processed = { events: [], logs: [], counts: new Map() };
      await processMessage(env, message.body, one);
      processed.events.push(...one.events);
      for (const r of one.logs) processed.logs.push(r);
      for (const [pid, counts] of one.counts) {
        const target = countsFor(processed, pid);
        for (const [k, v] of Object.entries(counts)) bump(target, k, v);
      }
      good.push(message);
    } catch (err) {
      // A message that cannot be parsed will never parse; let it go to the DLQ after retries.
      console.error(`process failed for ${message.body.key} (attempt ${message.attempts})`, err);
      message.retry({ delaySeconds: Math.min(300, 10 * message.attempts) });
    }
  }
  if (good.length === 0) return;
  try {
    const r = await writeProcessed(env, processed);
    console.log(JSON.stringify({ event: "ingested", messages: good.length, ...r }));
    for (const m of good) m.ack();
  } catch (err) {
    console.error("D1 write failed", err);
    for (const m of good) m.retry({ delaySeconds: Math.min(300, 10 * m.attempts) });
  }
}

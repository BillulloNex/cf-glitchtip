/**
 * Retention sweep (hourly cron). Deletes logs and events older than the project's retention
 * (per-project override, else LOG_RETENTION_DAYS / EVENT_RETENTION_DAYS). Issues are kept.
 * Raw R2 envelopes expire through the bucket lifecycle rule, not here.
 */
import { intVar, type Env } from "./env";

const DAY_MS = 86_400_000;
const CHUNK = 5000;
const MAX_ROUNDS = 40;
const COUNTER_DAYS = 400;

export interface RetentionProject {
  id: number;
  log_retention_days: number | null;
  event_retention_days: number | null;
}

export function retentionCutoffs(p: RetentionProject, env: Pick<Env, "LOG_RETENTION_DAYS" | "EVENT_RETENTION_DAYS">, now: number) {
  const logDays = p.log_retention_days && p.log_retention_days > 0 ? p.log_retention_days : intVar(env.LOG_RETENTION_DAYS, 30);
  const eventDays =
    p.event_retention_days && p.event_retention_days > 0 ? p.event_retention_days : intVar(env.EVENT_RETENTION_DAYS, 90);
  return { logsBefore: now - logDays * DAY_MS, eventsBefore: now - eventDays * DAY_MS, logDays, eventDays };
}

async function deleteInChunks(db: D1Database, sql: string, params: unknown[]): Promise<number> {
  let total = 0;
  for (let i = 0; i < MAX_ROUNDS; i++) {
    const r = await db.prepare(sql).bind(...params, CHUNK).run();
    const n = r.meta.changes ?? 0;
    total += n;
    if (n < CHUNK) break;
  }
  return total;
}

export async function runRetention(env: Env, now = Date.now()): Promise<{ logs: number; events: number; counters: number }> {
  const db = env.DB;
  const { results: projects } = await db
    .prepare(`SELECT id, log_retention_days, event_retention_days FROM projects`)
    .all<RetentionProject>();
  let logs = 0;
  let events = 0;
  for (const p of projects) {
    const { logsBefore, eventsBefore } = retentionCutoffs(p, env, now);
    logs += await deleteInChunks(
      db,
      `DELETE FROM logs WHERE id IN (SELECT id FROM logs WHERE project_id = ? AND timestamp < ? LIMIT ?)`,
      [p.id, logsBefore],
    );
    events += await deleteInChunks(
      db,
      `DELETE FROM events WHERE rowid IN (SELECT rowid FROM events WHERE project_id = ? AND timestamp < ? LIMIT ?)`,
      [p.id, eventsBefore],
    );
  }
  const cutoffDay = new Date(now - COUNTER_DAYS * DAY_MS).toISOString().slice(0, 10);
  const c = await db.prepare(`DELETE FROM counters WHERE day < ?`).bind(cutoffDay).run();
  return { logs, events, counters: c.meta.changes ?? 0 };
}

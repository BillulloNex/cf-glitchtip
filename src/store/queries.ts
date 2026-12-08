/** Read/admin queries shared by the REST API and the MCP server. */
import { publicUrl, type Env } from "../env";
import { forgetKey } from "../ingest/keys";
import { randomHex, utcDay } from "../lib/util";
import { dsnFor, snippetsFor } from "../snippets";

export interface ProjectRow {
  id: number;
  name: string;
  platform: string | null;
  active: number;
  rate_limit_per_min: number;
  daily_quota_items: number;
  daily_quota_bytes: number;
  log_retention_days: number | null;
  event_retention_days: number | null;
  created_at: number;
  public_key: string | null;
}

export interface ProjectView {
  id: number;
  name: string;
  platform: string | null;
  active: boolean;
  dsn: string | null;
  publicKey: string | null;
  limits: { ratePerMin: number; dailyItems: number; dailyBytes: number };
  retention: { logDays: number | null; eventDays: number | null };
  createdAt: number;
}

export interface IssueRow {
  id: string;
  project_id: number;
  fingerprint: string;
  title: string;
  culprit: string | null;
  type: string | null;
  value: string | null;
  level: string | null;
  platform: string | null;
  status: string;
  first_seen: number;
  last_seen: number;
  count: number;
  last_event_id: string | null;
  first_release: string | null;
  last_release: string | null;
  environment: string | null;
  regressed_at: number | null;
  status_changed_at: number | null;
}

export interface EventRow {
  id: string;
  project_id: number;
  issue_id: string;
  timestamp: number;
  received_at: number;
  level: string | null;
  platform: string | null;
  environment: string | null;
  release: string | null;
  title: string | null;
  culprit: string | null;
  user: string | null;
  url: string | null;
  tags: string | null;
  data: string;
}

export interface LogRowOut {
  id: number;
  project_id: number;
  timestamp: number;
  level: string;
  severity: number | null;
  message: string;
  source: string;
  logger: string | null;
  trace_id: string | null;
  environment: string | null;
  release: string | null;
  attributes: string | null;
}

const PROJECT_SELECT = `SELECT p.*, (SELECT public_key FROM project_keys k WHERE k.project_id = p.id AND k.revoked_at IS NULL
  ORDER BY created_at LIMIT 1) AS public_key FROM projects p`;

export function projectView(env: Env, r: ProjectRow): ProjectView {
  return {
    id: r.id,
    name: r.name,
    platform: r.platform,
    active: r.active === 1,
    dsn: r.public_key ? dsnFor(publicUrl(env), r.public_key, r.id) : null,
    publicKey: r.public_key,
    limits: { ratePerMin: r.rate_limit_per_min, dailyItems: r.daily_quota_items, dailyBytes: r.daily_quota_bytes },
    retention: { logDays: r.log_retention_days, eventDays: r.event_retention_days },
    createdAt: r.created_at,
  };
}

export async function listProjects(env: Env): Promise<ProjectView[]> {
  const { results } = await env.DB.prepare(`${PROJECT_SELECT} ORDER BY p.name`).all<ProjectRow>();
  return results.map((r) => projectView(env, r));
}

export async function getProject(env: Env, id: number): Promise<ProjectView | null> {
  const r = await env.DB.prepare(`${PROJECT_SELECT} WHERE p.id = ?`).bind(id).first<ProjectRow>();
  return r ? projectView(env, r) : null;
}

/** Accepts a numeric id or a project name (case-insensitive). */
export async function resolveProjectId(env: Env, ref: unknown): Promise<number | null> {
  if (ref === undefined || ref === null || ref === "") return null;
  const s = String(ref).trim();
  if (/^\d+$/.test(s)) {
    const r = await env.DB.prepare(`SELECT id FROM projects WHERE id = ?`).bind(Number(s)).first<{ id: number }>();
    if (r) return r.id;
  }
  const r = await env.DB.prepare(`SELECT id FROM projects WHERE lower(name) = lower(?)`).bind(s).first<{ id: number }>();
  return r ? r.id : null;
}

export function projectWithSnippets(env: Env, p: ProjectView) {
  return { ...p, snippets: p.dsn && p.publicKey ? snippetsFor(p.dsn, publicUrl(env), p.publicKey) : [] };
}

const NAME_RE = /^[a-z0-9][a-z0-9._-]{0,62}$/;

export class InputError extends Error {}

export interface ProjectInput {
  name?: unknown;
  platform?: unknown;
  active?: unknown;
  rateLimitPerMin?: unknown;
  dailyQuotaItems?: unknown;
  dailyQuotaBytes?: unknown;
  logRetentionDays?: unknown;
  eventRetentionDays?: unknown;
}

function posInt(v: unknown, field: string, nullable = false): number | null {
  if (v === null && nullable) return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new InputError(`${field} must be a positive integer${nullable ? " or null" : ""}`);
  return n;
}

export async function createProject(env: Env, input: ProjectInput): Promise<ProjectView> {
  const name = String(input.name ?? "").trim().toLowerCase();
  if (!NAME_RE.test(name)) throw new InputError("name must be 1-63 chars of a-z, 0-9, '.', '_' or '-'");
  const exists = await env.DB.prepare(`SELECT id FROM projects WHERE name = ?`).bind(name).first();
  if (exists) throw new InputError(`project ${name} already exists`);
  const now = Date.now();
  const platform = typeof input.platform === "string" ? input.platform.slice(0, 40) : null;
  const res = await env.DB.prepare(`INSERT INTO projects (name, platform, created_at) VALUES (?, ?, ?) RETURNING id`)
    .bind(name, platform, now)
    .first<{ id: number }>();
  const id = res!.id;
  await env.DB.prepare(`INSERT INTO project_keys (public_key, project_id, label, created_at) VALUES (?, ?, 'default', ?)`)
    .bind(randomHex(16), id, now)
    .run();
  if (
    input.rateLimitPerMin !== undefined ||
    input.dailyQuotaItems !== undefined ||
    input.dailyQuotaBytes !== undefined ||
    input.logRetentionDays !== undefined ||
    input.eventRetentionDays !== undefined
  ) {
    await updateProject(env, id, input);
  }
  return (await getProject(env, id))!;
}

export async function updateProject(env: Env, id: number, input: ProjectInput): Promise<ProjectView | null> {
  const sets: string[] = [];
  const params: unknown[] = [];
  if (input.name !== undefined) {
    const name = String(input.name).trim().toLowerCase();
    if (!NAME_RE.test(name)) throw new InputError("name must be 1-63 chars of a-z, 0-9, '.', '_' or '-'");
    sets.push("name = ?");
    params.push(name);
  }
  if (input.platform !== undefined) {
    sets.push("platform = ?");
    params.push(input.platform === null ? null : String(input.platform).slice(0, 40));
  }
  if (input.active !== undefined) {
    sets.push("active = ?");
    params.push(input.active ? 1 : 0);
  }
  const map: [keyof ProjectInput, string, boolean][] = [
    ["rateLimitPerMin", "rate_limit_per_min", false],
    ["dailyQuotaItems", "daily_quota_items", false],
    ["dailyQuotaBytes", "daily_quota_bytes", false],
    ["logRetentionDays", "log_retention_days", true],
    ["eventRetentionDays", "event_retention_days", true],
  ];
  for (const [k, col, nullable] of map) {
    if (input[k] !== undefined) {
      sets.push(`${col} = ?`);
      params.push(posInt(input[k], k, nullable));
    }
  }
  if (sets.length > 0) {
    await env.DB.prepare(`UPDATE projects SET ${sets.join(", ")} WHERE id = ?`)
      .bind(...params, id)
      .run();
    await env.LIMITER.get(env.LIMITER.idFromName(String(id))).reload(id);
  }
  return getProject(env, id);
}

/** Deletes a project and all its data (events, logs, issues, counters, keys). */
export async function deleteProject(env: Env, id: number): Promise<boolean> {
  const p = await getProject(env, id);
  if (!p) return false;
  const db = env.DB;
  for (let i = 0; i < 200; i++) {
    const r = await db.prepare(`DELETE FROM logs WHERE id IN (SELECT id FROM logs WHERE project_id = ? LIMIT 5000)`).bind(id).run();
    if ((r.meta.changes ?? 0) < 5000) break;
  }
  for (let i = 0; i < 200; i++) {
    const r = await db
      .prepare(`DELETE FROM events WHERE rowid IN (SELECT rowid FROM events WHERE project_id = ? LIMIT 5000)`)
      .bind(id)
      .run();
    if ((r.meta.changes ?? 0) < 5000) break;
  }
  const keys = await db.prepare(`SELECT public_key FROM project_keys WHERE project_id = ?`).bind(id).all<{ public_key: string }>();
  await db.batch([
    db.prepare(`DELETE FROM issues WHERE project_id = ?`).bind(id),
    db.prepare(`DELETE FROM counters WHERE project_id = ?`).bind(id),
    db.prepare(`DELETE FROM project_keys WHERE project_id = ?`).bind(id),
    db.prepare(`DELETE FROM projects WHERE id = ?`).bind(id),
  ]);
  for (const k of keys.results) forgetKey(k.public_key);
  await env.LIMITER.get(env.LIMITER.idFromName(String(id))).reload(id);
  return true;
}

export async function projectUsage(env: Env, id: number) {
  return env.LIMITER.get(env.LIMITER.idFromName(String(id))).usage(id);
}

// ------------------------------------------------------------------ issues & events

export type IssueSort = "last_seen" | "first_seen" | "count";

export interface IssueFilter {
  projectId?: number | null;
  status?: string | null;
  since?: number | null;
  sort?: IssueSort;
  limit?: number;
  offset?: number;
  query?: string | null;
}

export async function listIssues(env: Env, f: IssueFilter): Promise<{ issues: IssueRow[]; total: number }> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (f.projectId) {
    where.push("project_id = ?");
    params.push(f.projectId);
  }
  if (f.status && f.status !== "all") {
    where.push("status = ?");
    params.push(f.status);
  }
  if (f.since) {
    where.push("last_seen >= ?");
    params.push(f.since);
  }
  if (f.query) {
    where.push("(title LIKE ? OR culprit LIKE ?)");
    params.push(`%${f.query}%`, `%${f.query}%`);
  }
  const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const order = f.sort === "count" ? "count DESC" : f.sort === "first_seen" ? "first_seen DESC" : "last_seen DESC";
  const limit = Math.min(Math.max(f.limit ?? 25, 1), 200);
  const offset = Math.max(f.offset ?? 0, 0);
  const [rows, total] = await env.DB.batch([
    env.DB.prepare(`SELECT * FROM issues ${w} ORDER BY ${order} LIMIT ? OFFSET ?`).bind(...params, limit, offset),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM issues ${w}`).bind(...params),
  ]);
  return { issues: rows!.results as IssueRow[], total: ((total!.results[0] as { n: number }) ?? { n: 0 }).n };
}

export async function getIssue(env: Env, id: string): Promise<IssueRow | null> {
  return env.DB.prepare(`SELECT * FROM issues WHERE id = ?`).bind(id).first<IssueRow>();
}

export async function setIssueStatus(env: Env, id: string, status: string): Promise<IssueRow | null> {
  if (!["unresolved", "resolved", "ignored"].includes(status)) throw new InputError("status must be unresolved, resolved or ignored");
  await env.DB.prepare(`UPDATE issues SET status = ?, status_changed_at = ? WHERE id = ?`).bind(status, Date.now(), id).run();
  return getIssue(env, id);
}

export async function listEvents(env: Env, issueId: string, limit = 20, before?: number): Promise<EventRow[]> {
  const lim = Math.min(Math.max(limit, 1), 100);
  const stmt = before
    ? env.DB.prepare(`SELECT * FROM events WHERE issue_id = ? AND timestamp < ? ORDER BY timestamp DESC LIMIT ?`).bind(issueId, before, lim)
    : env.DB.prepare(`SELECT * FROM events WHERE issue_id = ? ORDER BY timestamp DESC LIMIT ?`).bind(issueId, lim);
  return (await stmt.all<EventRow>()).results;
}

export async function getEvent(env: Env, id: string): Promise<EventRow | null> {
  return env.DB.prepare(`SELECT * FROM events WHERE id = ?`).bind(id.replace(/-/g, "").toLowerCase()).first<EventRow>();
}

export async function latestEvent(env: Env, issue: IssueRow): Promise<EventRow | null> {
  if (issue.last_event_id) {
    const e = await getEvent(env, issue.last_event_id);
    if (e) return e;
  }
  return (await listEvents(env, issue.id, 1))[0] ?? null;
}

/** Tag value distribution over the most recent events of an issue. */
export async function issueTagSummary(env: Env, issueId: string, sample = 200): Promise<Record<string, Record<string, number>>> {
  const rows = (
    await env.DB.prepare(`SELECT tags, environment, release FROM events WHERE issue_id = ? ORDER BY timestamp DESC LIMIT ?`)
      .bind(issueId, sample)
      .all<{ tags: string | null; environment: string | null; release: string | null }>()
  ).results;
  const out: Record<string, Record<string, number>> = {};
  const add = (k: string, v: string) => {
    const m = (out[k] ??= {});
    m[v] = (m[v] ?? 0) + 1;
  };
  for (const r of rows) {
    if (r.environment) add("environment", r.environment);
    if (r.release) add("release", r.release);
    if (r.tags) {
      try {
        for (const [k, v] of Object.entries(JSON.parse(r.tags) as Record<string, string>)) {
          if (k !== "environment" && k !== "release") add(k, v);
        }
      } catch {
        // ignore
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------ logs

export interface LogFilter {
  query?: string | null;
  projectId?: number | null;
  level?: string | null;
  since?: number | null;
  until?: number | null;
  traceId?: string | null;
  limit?: number;
}

const LEVEL_ORDER = ["trace", "debug", "info", "warn", "error", "fatal"];

/** Plain words become prefix-matched terms; anything with FTS syntax is passed through. */
export function ftsQuery(q: string): string {
  const s = q.trim();
  if (/["()*:^]|\b(AND|OR|NOT|NEAR)\b/.test(s)) return s;
  return s
    .split(/\s+/)
    .filter(Boolean)
    .map((t) => `"${t.replace(/"/g, '""')}"*`)
    .join(" ");
}

function levelsAtLeast(level: string): string[] | null {
  let l = level.toLowerCase();
  if (l === "warning") l = "warn";
  const plus = l.endsWith("+");
  if (plus) l = l.slice(0, -1);
  const i = LEVEL_ORDER.indexOf(l);
  if (i === -1) return null;
  return plus ? LEVEL_ORDER.slice(i) : [l];
}

export async function searchLogs(env: Env, f: LogFilter): Promise<LogRowOut[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (f.projectId) {
    where.push("l.project_id = ?");
    params.push(f.projectId);
  }
  if (f.level) {
    const levels = levelsAtLeast(f.level);
    if (levels) {
      where.push(`l.level IN (${levels.map(() => "?").join(",")})`);
      params.push(...levels);
    }
  }
  if (f.since) {
    where.push("l.timestamp >= ?");
    params.push(f.since);
  }
  if (f.until) {
    where.push("l.timestamp < ?");
    params.push(f.until);
  }
  if (f.traceId) {
    where.push("l.trace_id = ?");
    params.push(f.traceId);
  }
  const limit = Math.min(Math.max(f.limit ?? 100, 1), 500);
  const q = f.query?.trim();
  if (q) {
    const w = where.length ? ` AND ${where.join(" AND ")}` : "";
    try {
      return (
        await env.DB.prepare(
          `SELECT l.* FROM logs_fts JOIN logs l ON l.id = logs_fts.rowid WHERE logs_fts MATCH ?${w} ORDER BY l.timestamp DESC LIMIT ?`,
        )
          .bind(ftsQuery(q), ...params, limit)
          .all<LogRowOut>()
      ).results;
    } catch (err) {
      // Bad FTS syntax: fall back to a substring scan.
      console.warn("fts query failed, falling back to LIKE", String(err));
      where.push("l.message LIKE ?");
      params.push(`%${q}%`);
    }
  }
  const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
  return (await env.DB.prepare(`SELECT l.* FROM logs l ${w} ORDER BY l.timestamp DESC LIMIT ?`).bind(...params, limit).all<LogRowOut>())
    .results;
}

// ------------------------------------------------------------------ overview & stats

export interface CounterRow {
  project_id: number;
  day: string;
  metric: string;
  value: number;
}

export async function counters(env: Env, sinceDay: string, projectId?: number | null): Promise<CounterRow[]> {
  const stmt = projectId
    ? env.DB.prepare(`SELECT * FROM counters WHERE day >= ? AND project_id = ? ORDER BY day`).bind(sinceDay, projectId)
    : env.DB.prepare(`SELECT * FROM counters WHERE day >= ? ORDER BY day`).bind(sinceDay);
  return (await stmt.all<CounterRow>()).results;
}

export async function dailySeries(env: Env, days: number, projectId?: number | null) {
  const since = Date.now() - (days - 1) * 86_400_000;
  const rows = await counters(env, utcDay(since), projectId);
  const dayList: string[] = [];
  for (let i = 0; i < days; i++) dayList.push(utcDay(since + i * 86_400_000));
  type Cell = { events: number; logs: number; dropped: number };
  const byDay = new Map<string, Map<number, Cell>>();
  for (const r of rows) {
    let m = byDay.get(r.day);
    if (!m) byDay.set(r.day, (m = new Map()));
    let cell = m.get(r.project_id);
    if (!cell) m.set(r.project_id, (cell = { events: 0, logs: 0, dropped: 0 }));
    if (r.metric === "stored.events") cell.events += r.value;
    else if (r.metric === "stored.logs") cell.logs += r.value;
    else if (r.metric.startsWith("dropped_items.")) cell.dropped += r.value;
  }
  return dayList.map((day) => ({
    day,
    projects: Object.fromEntries([...(byDay.get(day) ?? new Map<number, Cell>()).entries()]),
  }));
}

export async function overview(env: Env, since: number) {
  const db = env.DB;
  const sinceDay = utcDay(since);
  const [projects, eventCounts, newIssues, regressions, topIssues, counterRows, issueStatus] = await Promise.all([
    listProjects(env),
    db
      .prepare(
        `SELECT project_id, COUNT(*) AS n, SUM(CASE WHEN level IN ('error','fatal') THEN 1 ELSE 0 END) AS errors
         FROM events WHERE timestamp >= ? GROUP BY project_id`,
      )
      .bind(since)
      .all<{ project_id: number; n: number; errors: number }>(),
    db.prepare(`SELECT * FROM issues WHERE first_seen >= ? ORDER BY first_seen DESC LIMIT 25`).bind(since).all<IssueRow>(),
    db
      .prepare(`SELECT * FROM issues WHERE regressed_at >= ? AND status = 'unresolved' ORDER BY regressed_at DESC LIMIT 25`)
      .bind(since)
      .all<IssueRow>(),
    db
      .prepare(
        `SELECT i.*, e.n AS window_count FROM (SELECT issue_id, COUNT(*) AS n FROM events WHERE timestamp >= ? GROUP BY issue_id
         ORDER BY n DESC LIMIT 10) e JOIN issues i ON i.id = e.issue_id ORDER BY e.n DESC`,
      )
      .bind(since)
      .all<IssueRow & { window_count: number }>(),
    counters(env, sinceDay),
    db
      .prepare(`SELECT project_id, status, COUNT(*) AS n FROM issues GROUP BY project_id, status`)
      .all<{ project_id: number; status: string; n: number }>(),
  ]);

  const hours = Math.max(1, (Date.now() - since) / 3_600_000);
  const perProject = projects.map((p) => {
    const ev = eventCounts.results.find((r) => r.project_id === p.id);
    const c = counterRows.filter((r) => r.project_id === p.id);
    const sum = (pred: (m: string) => boolean) => c.filter((r) => pred(r.metric)).reduce((a, r) => a + r.value, 0);
    const dropped: Record<string, number> = {};
    for (const r of c) {
      if (r.metric.startsWith("dropped_items.") || r.metric.startsWith("dropped_requests.")) {
        dropped[r.metric] = (dropped[r.metric] ?? 0) + r.value;
      }
    }
    const statuses = issueStatus.results.filter((r) => r.project_id === p.id);
    return {
      id: p.id,
      name: p.name,
      events: ev?.n ?? 0,
      errors: ev?.errors ?? 0,
      errorsPerHour: Math.round(((ev?.errors ?? 0) / hours) * 100) / 100,
      logs: sum((m) => m === "stored.logs"),
      acceptedBytes: sum((m) => m === "accepted.bytes"),
      droppedItems: sum((m) => m.startsWith("dropped_items.")),
      droppedRequests: sum((m) => m.startsWith("dropped_requests.")),
      dropped,
      unresolvedIssues: statuses.find((s) => s.status === "unresolved")?.n ?? 0,
    };
  });

  return {
    since,
    countersSinceDay: sinceDay,
    projects: perProject,
    newIssues: newIssues.results,
    regressions: regressions.results,
    topIssues: topIssues.results,
  };
}

/**
 * ProjectLimiter: one Durable Object per project (named by project id).
 *
 * - Fixed-window rate limit: records (events + log records) per minute.
 * - Daily quota (UTC day): records and decompressed bytes.
 * - Counters (accepted / dropped by reason) are accumulated in memory and flushed to the D1
 *   `counters` table by an alarm every few seconds, so ingest never writes to D1 directly.
 *
 * A DO is single-threaded, so the counts are exact. Limits are read from D1 and cached.
 */
import { DurableObject } from "cloudflare:workers";
import type { Env } from "./env";
import { msUntilNextUtcDay, utcDay } from "./lib/util";

export interface Limits {
  active: boolean;
  ratePerMin: number;
  dailyItems: number;
  dailyBytes: number;
}

export interface AdmitRequest {
  projectId: number;
  /** Records counted against the rate limit and item quota (events + log records). */
  items: number;
  /** Decompressed bytes counted against the byte quota. */
  bytes: number;
  /** Counters to add when admitted (e.g. accepted.events, dropped_items.transaction). */
  counts: Record<string, number>;
}

export type DropReason = "rate_limited" | "quota_items" | "quota_bytes" | "inactive";

export interface AdmitResult {
  ok: boolean;
  reason?: DropReason;
  /** Seconds the client should wait (for 429 Retry-After). */
  retryAfter?: number;
}

export interface UsageSnapshot {
  limits: Limits;
  minute: { items: number; resetsIn: number };
  day: { day: string; items: number; bytes: number };
}

const LIMITS_TTL_MS = 30_000;
const FLUSH_DELAY_MS = 5_000;

interface DayState {
  day: string;
  items: number;
  bytes: number;
}

export class ProjectLimiter extends DurableObject<Env> {
  private projectId = 0;
  private limits: Limits | null = null;
  private limitsLoadedAt = 0;
  private minuteStart = 0;
  private minuteItems = 0;
  private dayState: DayState = { day: "", items: 0, bytes: 0 };
  /** Pending counter deltas: key `${day}|${metric}`. */
  private pending = new Map<string, number>();
  private alarmSet = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => {
      const [day, pid, pending] = await Promise.all([
        ctx.storage.get<DayState>("day"),
        ctx.storage.get<number>("projectId"),
        ctx.storage.get<[string, number][]>("pending"),
      ]);
      if (day) this.dayState = day;
      if (pid) this.projectId = pid;
      if (pending) for (const [k, v] of pending) this.pending.set(k, v);
      this.alarmSet = (await ctx.storage.getAlarm()) !== null;
    });
  }

  private async loadLimits(force = false): Promise<Limits> {
    const now = Date.now();
    if (!force && this.limits && now - this.limitsLoadedAt < LIMITS_TTL_MS) return this.limits;
    const row = await this.env.DB.prepare(
      `SELECT active, rate_limit_per_min, daily_quota_items, daily_quota_bytes FROM projects WHERE id = ?`,
    )
      .bind(this.projectId)
      .first<{ active: number; rate_limit_per_min: number; daily_quota_items: number; daily_quota_bytes: number }>();
    this.limits = row
      ? {
          active: row.active === 1,
          ratePerMin: row.rate_limit_per_min,
          dailyItems: row.daily_quota_items,
          dailyBytes: row.daily_quota_bytes,
        }
      : { active: false, ratePerMin: 0, dailyItems: 0, dailyBytes: 0 };
    this.limitsLoadedAt = now;
    return this.limits;
  }

  private roll(now: number): void {
    const minute = now - (now % 60_000);
    if (minute !== this.minuteStart) {
      this.minuteStart = minute;
      this.minuteItems = 0;
    }
    const day = utcDay(now);
    if (day !== this.dayState.day) this.dayState = { day, items: 0, bytes: 0 };
  }

  private add(metric: string, n: number): void {
    if (!n) return;
    const key = `${this.dayState.day}|${metric}`;
    this.pending.set(key, (this.pending.get(key) ?? 0) + n);
  }

  private async scheduleFlush(): Promise<void> {
    if (this.alarmSet) return;
    this.alarmSet = true;
    await this.ctx.storage.setAlarm(Date.now() + FLUSH_DELAY_MS);
  }

  private setProject(projectId: number): void {
    if (this.projectId !== projectId) {
      this.projectId = projectId;
      this.ctx.storage.put("projectId", projectId);
    }
  }

  async admit(req: AdmitRequest): Promise<AdmitResult> {
    this.setProject(req.projectId);
    const now = Date.now();
    this.roll(now);
    const limits = await this.loadLimits();

    let result: AdmitResult = { ok: true };
    if (!limits.active) {
      result = { ok: false, reason: "inactive", retryAfter: 3600 };
    } else if (this.dayState.bytes + req.bytes > limits.dailyBytes) {
      result = { ok: false, reason: "quota_bytes", retryAfter: Math.ceil(msUntilNextUtcDay(now) / 1000) };
    } else if (req.items > 0 && this.dayState.items + req.items > limits.dailyItems) {
      result = { ok: false, reason: "quota_items", retryAfter: Math.ceil(msUntilNextUtcDay(now) / 1000) };
    } else if (req.items > 0 && this.minuteItems + req.items > limits.ratePerMin) {
      result = { ok: false, reason: "rate_limited", retryAfter: Math.max(1, Math.ceil((this.minuteStart + 60_000 - now) / 1000)) };
    }

    if (result.ok) {
      this.minuteItems += req.items;
      this.dayState.items += req.items;
      this.dayState.bytes += req.bytes;
      this.dayState = { ...this.dayState };
      this.add("accepted.requests", 1);
      this.add("accepted.bytes", req.bytes);
      for (const [k, v] of Object.entries(req.counts)) this.add(k, v);
      // Persist usage right away (the output gate makes it durable before we reply), so a
      // DO restart never forgets quota already spent.
      this.ctx.storage.put("day", this.dayState);
    } else {
      this.add(`dropped_requests.${result.reason}`, 1);
      this.add(`dropped_items.${result.reason}`, req.items);
      this.add("dropped_bytes", req.bytes);
    }
    await this.scheduleFlush();
    return result;
  }

  /** Adds counters without a limit check (drops decided elsewhere, e.g. too large / blocked in isolate). */
  async record(projectId: number, counts: Record<string, number>): Promise<void> {
    this.setProject(projectId);
    this.roll(Date.now());
    for (const [k, v] of Object.entries(counts)) this.add(k, v);
    await this.scheduleFlush();
  }

  async usage(projectId: number): Promise<UsageSnapshot> {
    this.setProject(projectId);
    const now = Date.now();
    this.roll(now);
    const limits = await this.loadLimits();
    return {
      limits,
      minute: { items: this.minuteItems, resetsIn: Math.ceil((this.minuteStart + 60_000 - now) / 1000) },
      day: { ...this.dayState },
    };
  }

  /** Called after project limits change so they apply immediately. */
  async reload(projectId: number): Promise<Limits> {
    this.setProject(projectId);
    return this.loadLimits(true);
  }

  /** Resets today's usage (admin action, e.g. after raising a quota is not enough). */
  async resetDay(projectId: number): Promise<void> {
    this.setProject(projectId);
    this.dayState = { day: utcDay(Date.now()), items: 0, bytes: 0 };
    this.minuteItems = 0;
    await this.ctx.storage.put("day", this.dayState);
  }

  async alarm(): Promise<void> {
    this.alarmSet = false;
    await this.ctx.storage.put("day", this.dayState);
    if (this.pending.size === 0 || !this.projectId) {
      await this.ctx.storage.delete("pending");
      return;
    }
    const entries = [...this.pending.entries()];
    this.pending.clear();
    try {
      const stmt = this.env.DB.prepare(
        `INSERT INTO counters (project_id, day, metric, value) VALUES (?, ?, ?, ?)
         ON CONFLICT(project_id, day, metric) DO UPDATE SET value = value + excluded.value`,
      );
      await this.env.DB.batch(
        entries.map(([key, value]) => {
          const [day, metric] = key.split("|", 2) as [string, string];
          return stmt.bind(this.projectId, day, metric, value);
        }),
      );
      await this.ctx.storage.delete("pending");
    } catch (err) {
      console.error("limiter flush failed", err);
      for (const [k, v] of entries) this.pending.set(k, (this.pending.get(k) ?? 0) + v);
      await this.ctx.storage.put("pending", [...this.pending.entries()]);
      this.alarmSet = true;
      await this.ctx.storage.setAlarm(Date.now() + 30_000);
    }
  }
}

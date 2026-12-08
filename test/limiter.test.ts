import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProjectLimiter } from "../src/limiter";

/** In-memory DO storage + a fake D1 that serves the project row and records counter upserts. */
function harness(limits = { active: 1, rate_limit_per_min: 10, daily_quota_items: 25, daily_quota_bytes: 10_000 }) {
  const storage = new Map<string, unknown>();
  let alarm: number | null = null;
  const ctx = {
    blockConcurrencyWhile: (fn: () => Promise<void>) => fn(),
    storage: {
      get: async (k: string) => storage.get(k),
      put: async (k: string, v: unknown) => void storage.set(k, v),
      delete: async (k: string) => void storage.delete(k),
      getAlarm: async () => alarm,
      setAlarm: async (t: number) => void (alarm = t),
    },
  };
  const counters = new Map<string, number>();
  const db = {
    prepare(sql: string) {
      return {
        bind(...params: unknown[]) {
          return {
            sql,
            params,
            first: async () => (sql.includes("FROM projects") ? limits : null),
          };
        },
      };
    },
    async batch(stmts: { params: unknown[] }[]) {
      for (const s of stmts) {
        const [, day, metric, value] = s.params as [number, string, string, number];
        counters.set(`${day}|${metric}`, (counters.get(`${day}|${metric}`) ?? 0) + value);
      }
      return [];
    },
  };
  const lim = new ProjectLimiter(ctx as any, { DB: db } as any);
  const metric = (m: string) => [...counters.entries()].filter(([k]) => k.endsWith(`|${m}`)).reduce((a, [, v]) => a + v, 0);
  return { lim, counters, metric, limits, storage };
}

describe("ProjectLimiter", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-08T10:00:05Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("enforces the per-minute rate limit with Retry-After to the window end", async () => {
    const { lim, metric } = harness();
    for (let i = 0; i < 5; i++) expect((await lim.admit({ projectId: 1, items: 2, bytes: 10, counts: { "accepted.events": 2 } })).ok).toBe(true);
    const r = await lim.admit({ projectId: 1, items: 1, bytes: 10, counts: {} });
    expect(r).toMatchObject({ ok: false, reason: "rate_limited" });
    expect(r.retryAfter).toBe(55);
    // Next minute it is allowed again.
    vi.setSystemTime(new Date("2026-12-08T10:01:01Z"));
    expect((await lim.admit({ projectId: 1, items: 1, bytes: 10, counts: {} })).ok).toBe(true);
    await lim.alarm();
    expect(metric("accepted.events")).toBe(10);
    expect(metric("accepted.requests")).toBe(6);
    expect(metric("dropped_requests.rate_limited")).toBe(1);
    expect(metric("dropped_items.rate_limited")).toBe(1);
  });

  it("enforces the daily item quota until UTC midnight", async () => {
    const { lim } = harness({ active: 1, rate_limit_per_min: 1000, daily_quota_items: 5, daily_quota_bytes: 1e9 });
    expect((await lim.admit({ projectId: 1, items: 5, bytes: 1, counts: {} })).ok).toBe(true);
    const r = await lim.admit({ projectId: 1, items: 1, bytes: 1, counts: {} });
    expect(r.reason).toBe("quota_items");
    expect(r.retryAfter).toBe(14 * 3600 - 5);
    vi.setSystemTime(new Date("2026-12-09T00:00:01Z"));
    expect((await lim.admit({ projectId: 1, items: 1, bytes: 1, counts: {} })).ok).toBe(true);
  });

  it("enforces the daily byte quota even for envelopes without records", async () => {
    const { lim, metric } = harness({ active: 1, rate_limit_per_min: 1000, daily_quota_items: 1000, daily_quota_bytes: 1000 });
    expect((await lim.admit({ projectId: 1, items: 0, bytes: 900, counts: {} })).ok).toBe(true);
    expect(await lim.admit({ projectId: 1, items: 0, bytes: 200, counts: {} })).toMatchObject({ ok: false, reason: "quota_bytes" });
    await lim.alarm();
    expect(metric("dropped_bytes")).toBe(200);
    expect(metric("accepted.bytes")).toBe(900);
  });

  it("rejects inactive projects", async () => {
    const { lim } = harness({ active: 0, rate_limit_per_min: 1000, daily_quota_items: 1000, daily_quota_bytes: 1000 });
    expect(await lim.admit({ projectId: 1, items: 1, bytes: 1, counts: {} })).toMatchObject({ ok: false, reason: "inactive" });
  });

  it("records external drop counters and reports usage", async () => {
    const { lim, metric } = harness();
    await lim.record(1, { "dropped_requests.too_large": 2 });
    await lim.admit({ projectId: 1, items: 3, bytes: 100, counts: {} });
    const u = await lim.usage(1);
    expect(u.minute.items).toBe(3);
    expect(u.day).toMatchObject({ day: "2026-12-08", items: 3, bytes: 100 });
    await lim.alarm();
    expect(metric("dropped_requests.too_large")).toBe(2);
  });

  it("persists day usage across restarts", async () => {
    const h = harness({ active: 1, rate_limit_per_min: 1000, daily_quota_items: 4, daily_quota_bytes: 1e9 });
    await h.lim.admit({ projectId: 1, items: 4, bytes: 1, counts: {} });
    await h.lim.alarm();
    // New instance with the same storage.
    const ctx = (h.lim as any).ctx;
    const again = new ProjectLimiter(ctx, (h.lim as any).env);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect((await again.admit({ projectId: 1, items: 1, bytes: 1, counts: {} })).reason).toBe("quota_items");
  });
});

import { describe, expect, it } from "vitest";
import { bearerToken, checkToken } from "../src/auth";
import { keyFromDsn, keyFromGenericAuth, keyFromSentryAuth } from "../src/ingest/keys";
import { parseSince } from "../src/lib/util";
import { retentionCutoffs, runRetention } from "../src/retention";
import { ftsQuery } from "../src/store/queries";

const KEY = "0123456789abcdef0123456789abcdef";

describe("ingest key extraction", () => {
  it("reads X-Sentry-Auth", () => {
    expect(keyFromSentryAuth(`Sentry sentry_version=7, sentry_client=sentry.javascript.node/11.24.0, sentry_key=${KEY}`)).toBe(KEY);
    expect(keyFromSentryAuth(`Sentry sentry_key=${KEY},sentry_version=7`)).toBe(KEY);
    expect(keyFromSentryAuth("Bearer xyz")).toBeNull();
    expect(keyFromSentryAuth(undefined)).toBeNull();
  });

  it("reads DSNs from envelope headers", () => {
    expect(keyFromDsn(`https://${KEY}@logs.beenex.company/3`)).toBe(KEY);
    expect(keyFromDsn("not a url")).toBeNull();
  });

  it("reads generic auth for OTLP", () => {
    const url = new URL("https://x/v1/logs");
    expect(keyFromGenericAuth(new Headers({ authorization: `Bearer ${KEY}` }), url)).toBe(KEY);
    expect(keyFromGenericAuth(new Headers({ authorization: `Basic ${btoa(`${KEY}:`)}` }), url)).toBe(KEY);
    expect(keyFromGenericAuth(new Headers({ authorization: `Basic ${btoa(`vector:${KEY}`)}` }), url)).toBe(KEY);
    expect(keyFromGenericAuth(new Headers(), new URL(`https://x/v1/logs?sentry_key=${KEY}`))).toBe(KEY);
  });
});

describe("admin auth", () => {
  it("checks the bearer token in constant time", () => {
    const env = { ADMIN_TOKEN: "s3cret-token" } as any;
    expect(checkToken(env, bearerToken("Bearer s3cret-token"))).toBe(true);
    expect(checkToken(env, bearerToken("bearer   s3cret-token "))).toBe(true);
    expect(checkToken(env, bearerToken("Bearer wrong"))).toBe(false);
    expect(checkToken(env, null)).toBe(false);
    expect(checkToken({} as any, "anything")).toBe(false);
  });
});

describe("retention", () => {
  const DAY = 86_400_000;
  it("uses per-project overrides, else global vars", () => {
    const now = 1_000 * DAY;
    expect(retentionCutoffs({ id: 1, log_retention_days: null, event_retention_days: null }, { LOG_RETENTION_DAYS: "30", EVENT_RETENTION_DAYS: "90" }, now)).toMatchObject({
      logsBefore: now - 30 * DAY,
      eventsBefore: now - 90 * DAY,
    });
    expect(retentionCutoffs({ id: 1, log_retention_days: 7, event_retention_days: 14 }, {}, now)).toMatchObject({
      logsBefore: now - 7 * DAY,
      eventsBefore: now - 14 * DAY,
    });
    expect(retentionCutoffs({ id: 1, log_retention_days: null, event_retention_days: null }, {}, now)).toMatchObject({ logDays: 30, eventDays: 90 });
  });

  it("deletes in chunks until a short chunk", async () => {
    const calls: { sql: string; params: unknown[] }[] = [];
    let logChunks = [5000, 5000, 12];
    const db = {
      prepare(sql: string) {
        return {
          bind: (...params: unknown[]) => ({
            all: async () => ({ results: [{ id: 1, log_retention_days: null, event_retention_days: 3 }] }),
            run: async () => {
              calls.push({ sql, params });
              if (sql.includes("FROM logs")) return { meta: { changes: logChunks.shift() ?? 0 } };
              return { meta: { changes: sql.includes("FROM events") ? 4 : 1 } };
            },
          }),
          all: async () => ({ results: [{ id: 1, log_retention_days: null, event_retention_days: 3 }] }),
        };
      },
    };
    const now = 100 * DAY;
    const r = await runRetention({ DB: db, LOG_RETENTION_DAYS: "30" } as any, now);
    expect(r).toEqual({ logs: 10012, events: 4, counters: 1 });
    const evCall = calls.find((c) => c.sql.includes("FROM events"))!;
    expect(evCall.params).toEqual([1, now - 3 * DAY, 5000]);
    expect(calls.filter((c) => c.sql.includes("FROM logs"))).toHaveLength(3);
  });
});

describe("helpers", () => {
  it("parses since windows", () => {
    const now = 1_000_000_000_000;
    expect(parseSince("24h", 0, now)).toBe(now - 86_400_000);
    expect(parseSince("30m", 0, now)).toBe(now - 1_800_000);
    expect(parseSince("7d", 0, now)).toBe(now - 7 * 86_400_000);
    expect(parseSince("2026-12-08T00:00:00Z", 0, now)).toBe(Date.parse("2026-12-08T00:00:00Z"));
    expect(parseSince("1765000000", 0, now)).toBe(1765000000000);
    expect(parseSince("garbage", 5, now)).toBe(5);
  });

  it("builds FTS queries", () => {
    expect(ftsQuery("connection refused")).toBe('"connection"* "refused"*');
    expect(ftsQuery('"exact phrase" OR other')).toBe('"exact phrase" OR other');
    expect(ftsQuery("user@example.com")).toBe('"user@example.com"*');
  });
});

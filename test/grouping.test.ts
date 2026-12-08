import { describe, expect, it } from "vitest";
import { normalizeEvent } from "../src/ingest/event";
import { cleanFilename, fingerprintOf, groupingComponents, normalizeMessage } from "../src/ingest/grouping";

function exc(type: string, value: string, frames: object[]) {
  return { exception: { values: [{ type, value, stacktrace: { frames } }] } };
}

const appFrames = (line: number) => [
  { filename: "node:internal/process", function: "processTicks", lineno: 1, in_app: false },
  { filename: "/app/src/server.ts", function: "handle", lineno: line, colno: 3, in_app: true },
  { filename: "/app/src/db.ts", function: "query", lineno: line + 10, in_app: true },
];

describe("grouping", () => {
  it("ignores line numbers, values and library frames", async () => {
    const a = await fingerprintOf(exc("TypeError", "x is undefined (id 123)", appFrames(10)));
    const b = await fingerprintOf(exc("TypeError", "y is undefined (id 999)", appFrames(42)));
    expect(a).toBe(b);
  });

  it("distinguishes exception types and in-app functions", async () => {
    const base = await fingerprintOf(exc("TypeError", "x", appFrames(1)));
    expect(await fingerprintOf(exc("RangeError", "x", appFrames(1)))).not.toBe(base);
    const other = appFrames(1);
    other[2] = { ...other[2]!, function: "insert" };
    expect(await fingerprintOf(exc("TypeError", "x", other))).not.toBe(base);
  });

  it("uses all frames when none is in_app", () => {
    const comps = groupingComponents(exc("Error", "x", [{ filename: "a.js", function: "f" }, { filename: "b.js", function: "g" }]));
    expect(comps).toEqual(["type:Error", "frame:a.js:f", "frame:b.js:g"]);
  });

  it("falls back to type + normalized value without frames", () => {
    expect(groupingComponents({ exception: { values: [{ type: "Error", value: "timeout after 3000ms on 10.0.0.1" }] } })).toEqual([
      "type:Error",
      "value:timeout after <n>ms on <ip>",
    ]);
  });

  it("groups messages with numbers, uuids and hex stripped", async () => {
    const a = await fingerprintOf({ message: "user 42 failed: 3fa85f64-5717-4562-b3fc-2c963f66afa6 at 0xdeadbeef1" });
    const b = await fingerprintOf({ message: "user 7 failed: 9c858901-8a57-4791-81fe-4c455b099bc9 at 0xabc12345" });
    expect(a).toBe(b);
    expect(await fingerprintOf({ message: "something else 7" })).not.toBe(a);
  });

  it("prefers the logentry template", () => {
    expect(groupingComponents({ logentry: { message: "user %s logged in", formatted: "user bob logged in" } })).toEqual([
      "message:user %s logged in",
    ]);
  });

  it("honors SDK fingerprints and {{ default }}", async () => {
    const e1 = { fingerprint: ["db-down"], ...exc("A", "x", appFrames(1)) };
    const e2 = { fingerprint: ["db-down"], ...exc("B", "y", appFrames(9)) };
    expect(await fingerprintOf(e1)).toBe(await fingerprintOf(e2));
    const withDefault = groupingComponents({ fingerprint: ["{{ default }}", "tenant-1"], message: "hi 5" });
    expect(withDefault).toEqual(["message:hi <n>", "fp:tenant-1"]);
  });

  it("is deterministic", async () => {
    const e = exc("Error", "x", appFrames(1));
    expect(await fingerprintOf(e)).toBe(await fingerprintOf(structuredClone(e)));
  });

  it("cleans hashed filenames", () => {
    expect(cleanFilename("https://app.example.com/assets/index-3f2a1b9c.js?v=1")).toBe("/assets/index-<hash>.js");
    expect(cleanFilename("app:///_next/static/chunks/page-a1b2c3d4e5f6.js")).toBe("/_next/static/chunks/page-<hash>.js");
    expect(normalizeMessage("GET https://x.io/a?b=1 from a@b.co at 2026-12-08T10:00:00Z")).toBe("GET <url> from <email> at <ts>");
  });
});

describe("normalizeEvent", () => {
  it("builds title, culprit and truncates big fields", async () => {
    const raw = {
      event_id: "9ec79c33-ec99-42ab-8353-589fcb2e04dc",
      timestamp: 1765000000.25,
      platform: "node",
      environment: "production",
      release: "app@1.2.3",
      tags: { route: "/checkout" },
      user: { id: "u1", email: "a@b.co" },
      request: { url: "https://x.io/checkout", method: "POST" },
      extra: { big: "x".repeat(100_000) },
      breadcrumbs: { values: Array.from({ length: 300 }, (_, i) => ({ message: `crumb ${i}` })) },
      ...exc("TypeError", "Cannot read properties of undefined (reading 'id')\nmore", appFrames(5)),
    };
    const ev = await normalizeEvent(raw, 7, 1765000001000);
    expect(ev.id).toBe("9ec79c33ec9942ab8353589fcb2e04dc");
    expect(ev.title).toBe("TypeError: Cannot read properties of undefined (reading 'id')");
    expect(ev.culprit).toBe("/app/src/db.ts in query");
    expect(ev.timestamp).toBe(1765000000250);
    expect(ev.level).toBe("error");
    expect(ev.issueId).toMatch(/^[0-9a-f]{16}$/);
    expect(ev.tags).toEqual({ route: "/checkout" });
    expect(ev.user).toBe("u1 a@b.co");
    expect(ev.truncated).toBeGreaterThan(0);
    const data = JSON.parse(ev.data);
    expect(data.breadcrumbs.values).toHaveLength(100);
    expect(data.breadcrumbs.values[99].message).toBe("crumb 299");
    expect(data.extra.big.length).toBeLessThan(9000);
    expect(ev.data.length).toBeLessThanOrEqual(256 * 1024);
  });

  it("issue id depends on project", async () => {
    const e = { message: "hello" };
    expect((await normalizeEvent(e, 1, 0)).issueId).not.toBe((await normalizeEvent(e, 2, 0)).issueId);
  });

  it("keeps huge events under the size cap", async () => {
    const frames = Array.from({ length: 500 }, (_, i) => ({ function: `f${i}`, filename: "a.js", vars: { v: "y".repeat(5000) } }));
    const ev = await normalizeEvent({ ...exc("E", "v", frames), threads: { values: [{ x: "z".repeat(8000) }] } }, 1, 0);
    expect(ev.data.length).toBeLessThanOrEqual(256 * 1024);
    expect(JSON.parse(ev.data).exception.values[0].stacktrace.frames.length).toBeLessThanOrEqual(100);
  });
});

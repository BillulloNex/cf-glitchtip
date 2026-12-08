import { gzipSync, deflateSync, brotliCompressSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { classifyEnvelope } from "../src/ingest/classify";
import { BodyTooLargeError, decompressBody } from "../src/ingest/compression";
import { EnvelopeError, parseEnvelope, serializeEnvelope } from "../src/ingest/envelope";

const enc = new TextEncoder();

function envelope(...lines: (string | object)[]): Uint8Array {
  return enc.encode(lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n") + "\n");
}

const event = { event_id: "9ec79c33ec9942ab8353589fcb2e04dc", level: "error", exception: { values: [{ type: "Error", value: "boom" }] } };
const logs = {
  items: [
    { timestamp: 1765000000.5, level: "info", body: "hello world", attributes: { "sentry.environment": { value: "prod", type: "string" } } },
    { timestamp: 1765000001, level: "warn", body: "careful" },
  ],
};

describe("parseEnvelope", () => {
  it("parses multi-item envelopes with and without length headers", () => {
    const evJson = JSON.stringify(event);
    const bytes = envelope(
      { event_id: event.event_id, sent_at: "2026-12-08T00:00:00Z" },
      { type: "event", length: enc.encode(evJson).byteLength },
      evJson,
      { type: "log", item_count: 2, content_type: "application/vnd.sentry.items.log+json" },
      logs,
      { type: "session" },
      { sid: "abc", status: "ok" },
    );
    const env = parseEnvelope(bytes);
    expect(env.headers.event_id).toBe(event.event_id);
    expect(env.items.map((i) => i.type)).toEqual(["event", "log", "session"]);
    expect(JSON.parse(new TextDecoder().decode(env.items[0]!.payload)).exception.values[0].value).toBe("boom");
  });

  it("handles binary attachments with length and no trailing newline", () => {
    const bin = new Uint8Array([0, 1, 2, 0x0a, 0xff, 0x0a]);
    const head = enc.encode(`{}\n{"type":"attachment","length":${bin.length},"filename":"a.bin"}\n`);
    const tail = enc.encode(`\n{"type":"event"}\n${JSON.stringify(event)}`);
    const bytes = new Uint8Array([...head, ...bin, ...tail]);
    const env = parseEnvelope(bytes);
    expect(env.items.map((i) => i.type)).toEqual(["attachment", "event"]);
    expect([...env.items[0]!.payload]).toEqual([...bin]);
  });

  it("accepts an empty item payload and blank lines", () => {
    const env = parseEnvelope(enc.encode(`{}\n\n{"type":"client_report","length":0}\n\n`));
    expect(env.items).toHaveLength(1);
    expect(env.items[0]!.payload.byteLength).toBe(0);
  });

  it("rejects garbage", () => {
    expect(() => parseEnvelope(new Uint8Array([0xff, 0xfe, 0x00, 0x01]))).toThrow(EnvelopeError);
    expect(() => parseEnvelope(enc.encode("not json\n"))).toThrow(EnvelopeError);
    expect(() => parseEnvelope(enc.encode(`{}\n{"type":"event","length":999}\n{}`))).toThrow(EnvelopeError);
    expect(() => parseEnvelope(enc.encode(`{}\n{"nope":1}\n{}`))).toThrow(EnvelopeError);
  });

  it("round-trips kept items through serializeEnvelope", () => {
    const env = parseEnvelope(envelope({ dsn: "x" }, { type: "event" }, event, { type: "log", item_count: 2 }, logs));
    const again = parseEnvelope(enc.encode(serializeEnvelope(env)));
    expect(again.items.map((i) => i.type)).toEqual(["event", "log"]);
    expect(again.headers.dsn).toBe("x");
  });
});

describe("decompressBody", () => {
  const plain = envelope({}, { type: "event" }, event);
  const MAX = 1024 * 1024;

  it("honors content-encoding gzip/deflate/br", () => {
    expect(decompressBody(gzipSync(plain), "gzip", MAX)).toEqual(plain);
    expect(decompressBody(deflateSync(plain), "deflate", MAX)).toEqual(plain);
    expect(decompressBody(brotliCompressSync(plain), "br", MAX)).toEqual(plain);
    expect(decompressBody(plain, "identity", MAX)).toEqual(plain);
  });

  it("sniffs unlabelled gzip, zlib and brotli", () => {
    expect(decompressBody(gzipSync(plain), null, MAX)).toEqual(plain);
    expect(decompressBody(deflateSync(plain), null, MAX)).toEqual(plain);
    expect(decompressBody(brotliCompressSync(plain), null, MAX)).toEqual(plain);
    expect(decompressBody(plain, null, MAX)).toEqual(plain);
  });

  it("tolerates mislabelled encodings", () => {
    expect(decompressBody(deflateSync(plain), "gzip", MAX)).toEqual(plain);
    expect(decompressBody(gzipSync(plain), "deflate", MAX)).toEqual(plain);
  });

  it("caps decompressed size (zip bomb)", () => {
    const bomb = gzipSync(new Uint8Array(5 * 1024 * 1024));
    expect(bomb.byteLength).toBeLessThan(20_000);
    expect(() => decompressBody(bomb, "gzip", MAX)).toThrow(BodyTooLargeError);
    expect(() => decompressBody(bomb, null, MAX)).toThrow(BodyTooLargeError);
  });
});

describe("classifyEnvelope", () => {
  it("keeps events and logs, counts and drops everything else", () => {
    const env = parseEnvelope(
      envelope(
        {},
        { type: "event" },
        event,
        { type: "log", item_count: 2 },
        logs,
        { type: "transaction" },
        { type: "transaction", spans: [] },
        { type: "session" },
        { sid: "1" },
        { type: "replay_recording" },
        "xx",
        { type: "client_report" },
        { discarded_events: [] },
      ),
    );
    const c = classifyEnvelope(env);
    expect(c.kept.items.map((i) => i.type)).toEqual(["event", "log"]);
    expect(c.events).toBe(1);
    expect(c.logs).toBe(2);
    expect(c.records).toBe(3);
    expect(c.eventId).toBe(event.event_id);
    expect(c.counts).toMatchObject({
      "accepted.events": 1,
      "accepted.logs": 2,
      "dropped_items.transaction": 1,
      "dropped_items.session": 1,
      "dropped_items.replay_recording": 1,
      "dropped_items.client_report": 1,
    });
  });

  it("drops non-UTF-8 log items as binary", () => {
    const head = enc.encode(`{}\n{"type":"log","item_count":3,"length":4}\n`);
    const env = parseEnvelope(new Uint8Array([...head, 0xff, 0xfe, 0x00, 0x80, 0x0a]));
    const c = classifyEnvelope(env);
    expect(c.kept.items).toHaveLength(0);
    expect(c.counts["dropped_items.binary"]).toBe(3);
    expect(c.records).toBe(0);
  });

  it("drops invalid event payloads", () => {
    const c = classifyEnvelope(parseEnvelope(envelope({}, { type: "event" }, "[1,2]")));
    expect(c.kept.items).toHaveLength(0);
    expect(c.counts["dropped_items.invalid_event"]).toBe(1);
  });
});

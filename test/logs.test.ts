import { describe, expect, it } from "vitest";
import { looksBinary, normalizeLogLevel, otlpLogRows, sentryLogRows, type LogBatch } from "../src/ingest/logs";
import { decodeLogsJson, decodeLogsProto } from "../src/otlp/logs";

// --- tiny protobuf writer for test payloads
const te = new TextEncoder();
function varint(n: number | bigint): number[] {
  let v = BigInt(n);
  const out: number[] = [];
  while (v > 127n) {
    out.push(Number((v & 127n) | 128n));
    v >>= 7n;
  }
  out.push(Number(v));
  return out;
}
const tag = (field: number, wire: number) => varint(field * 8 + wire);
const len = (field: number, bytes: number[] | Uint8Array) => [...tag(field, 2), ...varint(bytes.length), ...bytes];
const str = (field: number, s: string) => len(field, [...te.encode(s)]);
function fixed64(field: number, v: bigint): number[] {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, v, true);
  return [...tag(field, 1), ...b];
}
const anyString = (s: string) => str(1, s);
const kv = (k: string, valueBytes: number[]) => [...str(1, k), ...len(2, valueBytes)];

function logRecord(opts: { body: number[]; sev?: number; text?: string; attrs?: number[][]; t?: bigint; trace?: number[] }) {
  return [
    ...fixed64(1, opts.t ?? 1765000000123000000n),
    ...tag(2, 0),
    ...varint(opts.sev ?? 9),
    ...(opts.text ? str(3, opts.text) : []),
    ...len(5, opts.body),
    ...(opts.attrs ?? []).flatMap((a) => len(6, a)),
    ...(opts.trace ? len(9, opts.trace) : []),
  ];
}

function request(records: number[][]): Uint8Array {
  // ResourceLogs.resource(1) -> Resource.attributes(1) -> KeyValue
  const resourceMsg = len(1, len(1, kv("service.name", anyString("api"))));
  const scope = len(1, str(1, "my.logger"));
  const scopeLogs = len(2, [...scope, ...records.flatMap((r) => len(2, r))]);
  const resourceLogs = len(1, [...resourceMsg, ...scopeLogs]);
  return new Uint8Array(resourceLogs);
}

describe("looksBinary", () => {
  it("flags NULs, control chars and replacement chars", () => {
    expect(looksBinary("hello\u0000world")).toBe(true);
    expect(looksBinary("\u0001\u0002\u0003\u0004abc")).toBe(true);
    expect(looksBinary("���ab")).toBe(true);
    expect(looksBinary("normal log line\twith tab\nand newline \u001b[31mred\u001b[0m")).toBe(false);
    expect(looksBinary("héllo wörld 日本語")).toBe(false);
  });
});

describe("normalizeLogLevel", () => {
  it("maps names and severity numbers", () => {
    expect(normalizeLogLevel("WARNING")).toBe("warn");
    expect(normalizeLogLevel("critical")).toBe("fatal");
    expect(normalizeLogLevel(undefined, 17)).toBe("error");
    expect(normalizeLogLevel("", 5)).toBe("debug");
    expect(normalizeLogLevel(undefined)).toBe("info");
  });
});

describe("sentry log items", () => {
  it("flattens attributes and drops binary bodies", () => {
    const out: LogBatch = { rows: [], dropped: {} };
    sentryLogRows(
      {
        items: [
          {
            timestamp: 1765000000.5,
            level: "info",
            body: "user signed in",
            trace_id: "abc",
            severity_number: 9,
            attributes: {
              "sentry.environment": { value: "production", type: "string" },
              "sentry.release": { value: "1.0.0", type: "string" },
              userId: { value: 42, type: "integer" },
            },
          },
          { timestamp: 1765000001, level: "error", body: "bin\u0000\u0001\u0002" },
          "garbage",
        ],
      },
      3,
      0,
      {},
      out,
    );
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]).toMatchObject({
      projectId: 3,
      timestamp: 1765000000500,
      level: "info",
      message: "user signed in",
      environment: "production",
      release: "1.0.0",
      traceId: "abc",
      source: "sentry",
    });
    expect(JSON.parse(out.rows[0]!.attributes!).userId).toBe(42);
    expect(out.dropped).toEqual({ "dropped_items.binary": 1, "dropped_items.invalid_log": 1 });
  });
});

describe("OTLP logs", () => {
  it("decodes protobuf, maps severity and drops bytes bodies", () => {
    const body = request([
      logRecord({ body: anyString("disk almost full"), sev: 13, attrs: [kv("disk", anyString("/dev/sda1"))], trace: [1, 2, 3, 4] }),
      logRecord({ body: len(7, [0, 1, 2, 3]) }), // bytesValue
      logRecord({ body: anyString("\u0000\u0000binary") }),
    ]);
    const decoded = decodeLogsProto(body);
    expect(decoded[0]!.resource["service.name"]).toBe("api");
    expect(decoded[0]!.scopeLogs[0]!.logRecords).toHaveLength(3);
    const out: LogBatch = { rows: [], dropped: {} };
    otlpLogRows(decoded, 5, 0, out);
    expect(out.rows).toHaveLength(1);
    expect(out.rows[0]).toMatchObject({ level: "warn", message: "disk almost full", logger: "api", traceId: "01020304", timestamp: 1765000000123 });
    expect(JSON.parse(out.rows[0]!.attributes!)).toMatchObject({ disk: "/dev/sda1", "otel.scope.name": "my.logger" });
    expect(out.dropped["dropped_items.binary"]).toBe(2);
  });

  it("decodes OTLP JSON", () => {
    const decoded = decodeLogsJson({
      resourceLogs: [
        {
          resource: { attributes: [{ key: "service.name", value: { stringValue: "web" } }, { key: "deployment.environment.name", value: { stringValue: "prod" } }] },
          scopeLogs: [
            {
              scope: { name: "s" },
              logRecords: [
                { timeUnixNano: "1765000000000000000", severityText: "ERROR", body: { stringValue: "boom" }, attributes: [{ key: "k", value: { intValue: "7" } }] },
                { body: { kvlistValue: { values: [{ key: "a", value: { boolValue: true } }] } } },
              ],
            },
          ],
        },
      ],
    });
    const out: LogBatch = { rows: [], dropped: {} };
    otlpLogRows(decoded, 1, 99, out);
    expect(out.rows[0]).toMatchObject({ level: "error", message: "boom", environment: "prod", logger: "web", timestamp: 1765000000000 });
    expect(out.rows[1]).toMatchObject({ message: '{"a":true}', timestamp: 99 });
  });
});

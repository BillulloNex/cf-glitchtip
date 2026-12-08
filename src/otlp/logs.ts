/**
 * OTLP logs decoding: ExportLogsServiceRequest as protobuf or JSON.
 * (opentelemetry/proto/collector/logs/v1/logs_service.proto)
 *
 * Protobuf reader adapted from LangFlare's dependency-free OTLP trace decoder: only the fields
 * BeeLogs uses are decoded; everything else is skipped by wire type.
 */

export type Attributes = Record<string, unknown>;

export interface OtlpLogRecord {
  timeUnixNano: bigint;
  observedTimeUnixNano: bigint;
  severityNumber: number;
  severityText: string;
  body: unknown;
  /** True when the body was an OTLP bytesValue (binary). */
  bodyIsBytes: boolean;
  attributes: Attributes;
  traceId: string;
  spanId: string;
  eventName: string;
}

export interface OtlpScopeLogs {
  scope: { name: string; version: string };
  logRecords: OtlpLogRecord[];
}

export interface OtlpResourceLogs {
  resource: Attributes;
  scopeLogs: OtlpScopeLogs[];
}

// ---------------------------------------------------------------- protobuf

const WIRE_VARINT = 0;
const WIRE_FIXED64 = 1;
const WIRE_LEN = 2;
const WIRE_FIXED32 = 5;

const utf8 = new TextDecoder("utf-8");
const BYTES = Symbol("bytes");

class Reader {
  pos: number;
  private readonly view: DataView;

  constructor(
    private readonly buf: Uint8Array,
    start = 0,
    readonly end = buf.length,
  ) {
    this.pos = start;
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  get done(): boolean {
    return this.pos >= this.end;
  }

  varintBig(): bigint {
    let result = 0n;
    let shift = 0n;
    for (;;) {
      if (this.pos >= this.end) throw new Error("protobuf: truncated varint");
      const byte = this.buf[this.pos++]!;
      result |= BigInt(byte & 0x7f) << shift;
      if ((byte & 0x80) === 0) return result;
      shift += 7n;
      if (shift > 70n) throw new Error("protobuf: varint too long");
    }
  }

  varint(): number {
    let result = 0;
    let multiplier = 1;
    for (let i = 0; i < 10; i++) {
      if (this.pos >= this.end) throw new Error("protobuf: truncated varint");
      const byte = this.buf[this.pos++]!;
      result += (byte & 0x7f) * multiplier;
      if ((byte & 0x80) === 0) return result;
      multiplier *= 128;
    }
    throw new Error("protobuf: varint too long");
  }

  fixed64(): bigint {
    if (this.pos + 8 > this.end) throw new Error("protobuf: truncated fixed64");
    const v = this.view.getBigUint64(this.pos, true);
    this.pos += 8;
    return v;
  }

  double(): number {
    if (this.pos + 8 > this.end) throw new Error("protobuf: truncated double");
    const v = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    return v;
  }

  lenRange(): [number, number] {
    const len = this.varint();
    const start = this.pos;
    const end = start + len;
    if (end > this.end) throw new Error("protobuf: truncated length-delimited field");
    this.pos = end;
    return [start, end];
  }

  bytes(): Uint8Array {
    const [s, e] = this.lenRange();
    return this.buf.subarray(s, e);
  }

  string(): string {
    return utf8.decode(this.bytes());
  }

  sub(): Reader {
    const [s, e] = this.lenRange();
    return new Reader(this.buf, s, e);
  }

  skip(wireType: number): void {
    switch (wireType) {
      case WIRE_VARINT:
        this.varintBig();
        return;
      case WIRE_FIXED64:
        this.pos += 8;
        return;
      case WIRE_LEN:
        this.lenRange();
        return;
      case WIRE_FIXED32:
        this.pos += 4;
        return;
      default:
        throw new Error(`protobuf: unsupported wire type ${wireType}`);
    }
  }

  tag(): [field: number, wireType: number] {
    const t = this.varint();
    return [Math.floor(t / 8), t & 7];
  }
}

function hex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += bytes[i]!.toString(16).padStart(2, "0");
  return out;
}

function int64ToJs(v: bigint): number | string {
  const signed = BigInt.asIntN(64, v);
  return signed >= BigInt(Number.MIN_SAFE_INTEGER) && signed <= BigInt(Number.MAX_SAFE_INTEGER)
    ? Number(signed)
    : signed.toString();
}

/** Returns the JS value; bytes values are returned as { [BYTES]: Uint8Array }. */
function decodeAnyValue(r: Reader): unknown {
  let value: unknown = null;
  while (!r.done) {
    const [field, wt] = r.tag();
    switch (field) {
      case 1:
        value = r.string();
        break;
      case 2:
        value = r.varint() !== 0;
        break;
      case 3:
        value = int64ToJs(r.varintBig());
        break;
      case 4:
        value = r.double();
        break;
      case 5: {
        const arr: unknown[] = [];
        const ar = r.sub();
        while (!ar.done) {
          const [f, w] = ar.tag();
          if (f === 1) arr.push(decodeAnyValue(ar.sub()));
          else ar.skip(w);
        }
        value = arr;
        break;
      }
      case 6: {
        const obj: Record<string, unknown> = {};
        const kr = r.sub();
        while (!kr.done) {
          const [f, w] = kr.tag();
          if (f === 1) {
            const [k, v] = decodeKeyValue(kr.sub());
            obj[k] = v;
          } else kr.skip(w);
        }
        value = obj;
        break;
      }
      case 7:
        value = { [BYTES]: r.bytes() };
        break;
      default:
        r.skip(wt);
    }
  }
  return value;
}

function decodeKeyValue(r: Reader): [string, unknown] {
  let key = "";
  let value: unknown = null;
  while (!r.done) {
    const [field, wt] = r.tag();
    if (field === 1) key = r.string();
    else if (field === 2) value = decodeAnyValue(r.sub());
    else r.skip(wt);
  }
  return [key, value];
}

/** Attribute values that were bytes become a short placeholder (we never store binary). */
function plainAttr(v: unknown): unknown {
  if (v && typeof v === "object" && BYTES in (v as object)) return `<${(v as any)[BYTES].length} bytes>`;
  if (Array.isArray(v)) return v.map(plainAttr);
  if (v && typeof v === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) o[k] = plainAttr(x);
    return o;
  }
  return v;
}

function addAttribute(attrs: Attributes, r: Reader): void {
  const [k, v] = decodeKeyValue(r);
  if (k) attrs[k] = plainAttr(v);
}

function decodeLogRecord(r: Reader): OtlpLogRecord {
  const rec: OtlpLogRecord = {
    timeUnixNano: 0n,
    observedTimeUnixNano: 0n,
    severityNumber: 0,
    severityText: "",
    body: null,
    bodyIsBytes: false,
    attributes: {},
    traceId: "",
    spanId: "",
    eventName: "",
  };
  while (!r.done) {
    const [field, wt] = r.tag();
    switch (field) {
      case 1:
        if (wt === WIRE_FIXED64) rec.timeUnixNano = r.fixed64();
        else r.skip(wt);
        break;
      case 2:
        rec.severityNumber = r.varint();
        break;
      case 3:
        rec.severityText = r.string();
        break;
      case 5: {
        const v = decodeAnyValue(r.sub());
        if (v && typeof v === "object" && BYTES in (v as object)) {
          rec.bodyIsBytes = true;
          rec.body = null;
        } else rec.body = plainAttr(v);
        break;
      }
      case 6:
        addAttribute(rec.attributes, r.sub());
        break;
      case 9:
        rec.traceId = hex(r.bytes());
        break;
      case 10:
        rec.spanId = hex(r.bytes());
        break;
      case 11:
        if (wt === WIRE_FIXED64) rec.observedTimeUnixNano = r.fixed64();
        else r.skip(wt);
        break;
      case 12:
        rec.eventName = r.string();
        break;
      default:
        r.skip(wt);
    }
  }
  return rec;
}

function decodeScopeLogs(r: Reader): OtlpScopeLogs {
  const sl: OtlpScopeLogs = { scope: { name: "", version: "" }, logRecords: [] };
  while (!r.done) {
    const [field, wt] = r.tag();
    if (field === 1) {
      const sr = r.sub();
      while (!sr.done) {
        const [f, w] = sr.tag();
        if (f === 1) sl.scope.name = sr.string();
        else if (f === 2) sl.scope.version = sr.string();
        else sr.skip(w);
      }
    } else if (field === 2) sl.logRecords.push(decodeLogRecord(r.sub()));
    else r.skip(wt);
  }
  return sl;
}

function decodeResourceLogs(r: Reader): OtlpResourceLogs {
  const rl: OtlpResourceLogs = { resource: {}, scopeLogs: [] };
  while (!r.done) {
    const [field, wt] = r.tag();
    if (field === 1) {
      const rr = r.sub();
      while (!rr.done) {
        const [f, w] = rr.tag();
        if (f === 1) addAttribute(rl.resource, rr.sub());
        else rr.skip(w);
      }
    } else if (field === 2) rl.scopeLogs.push(decodeScopeLogs(r.sub()));
    else r.skip(wt);
  }
  return rl;
}

export function decodeLogsProto(buf: Uint8Array): OtlpResourceLogs[] {
  const r = new Reader(buf);
  const out: OtlpResourceLogs[] = [];
  while (!r.done) {
    const [field, wt] = r.tag();
    if (field === 1) out.push(decodeResourceLogs(r.sub()));
    else r.skip(wt);
  }
  return out;
}

// ---------------------------------------------------------------- JSON

type J = Record<string, any>;

function toBigInt(v: unknown): bigint {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isFinite(v)) return BigInt(Math.trunc(v));
  if (typeof v === "string" && /^\d+$/.test(v)) return BigInt(v);
  return 0n;
}

function jsonAny(v: J | null | undefined): { value: unknown; bytes: boolean } {
  if (!v || typeof v !== "object") return { value: null, bytes: false };
  if ("stringValue" in v) return { value: v.stringValue, bytes: false };
  if ("boolValue" in v) return { value: Boolean(v.boolValue), bytes: false };
  if ("intValue" in v) {
    const n = Number(v.intValue);
    return { value: Number.isSafeInteger(n) ? n : String(v.intValue), bytes: false };
  }
  if ("doubleValue" in v) return { value: Number(v.doubleValue), bytes: false };
  if ("arrayValue" in v) return { value: ((v.arrayValue?.values ?? []) as J[]).map((x) => jsonAny(x).value), bytes: false };
  if ("kvlistValue" in v) return { value: jsonAttrs(v.kvlistValue?.values), bytes: false };
  if ("bytesValue" in v) return { value: null, bytes: true };
  return { value: null, bytes: false };
}

function jsonAttrs(list: unknown): Attributes {
  const out: Attributes = {};
  if (!Array.isArray(list)) return out;
  for (const kv of list as J[]) {
    if (kv && typeof kv.key === "string") {
      const a = jsonAny(kv.value);
      out[kv.key] = a.bytes ? "<bytes>" : a.value;
    }
  }
  return out;
}

function normalizeJsonId(id: unknown): string {
  if (typeof id !== "string" || !id) return "";
  if (/^[0-9a-f]+$/i.test(id)) return id.toLowerCase();
  try {
    const bin = atob(id);
    let out = "";
    for (let i = 0; i < bin.length; i++) out += bin.charCodeAt(i).toString(16).padStart(2, "0");
    return out;
  } catch {
    return "";
  }
}

export function decodeLogsJson(body: unknown): OtlpResourceLogs[] {
  const root = (body ?? {}) as J;
  const rls: J[] = Array.isArray(root.resourceLogs) ? root.resourceLogs : [];
  return rls.map((rl) => ({
    resource: jsonAttrs(rl.resource?.attributes),
    scopeLogs: ((rl.scopeLogs ?? []) as J[]).map((sl) => ({
      scope: { name: sl.scope?.name ?? "", version: sl.scope?.version ?? "" },
      logRecords: ((sl.logRecords ?? []) as J[]).map((lr): OtlpLogRecord => {
        const body = jsonAny(lr.body);
        return {
          timeUnixNano: toBigInt(lr.timeUnixNano),
          observedTimeUnixNano: toBigInt(lr.observedTimeUnixNano),
          severityNumber: Number(lr.severityNumber) || 0,
          severityText: typeof lr.severityText === "string" ? lr.severityText : "",
          body: body.value,
          bodyIsBytes: body.bytes,
          attributes: jsonAttrs(lr.attributes),
          traceId: normalizeJsonId(lr.traceId),
          spanId: normalizeJsonId(lr.spanId),
          eventName: typeof lr.eventName === "string" ? lr.eventName : "",
        };
      }),
    })),
  }));
}

export function decodeLogsBody(bytes: Uint8Array, contentType: string): OtlpResourceLogs[] {
  if (contentType.toLowerCase().includes("json")) return decodeLogsJson(JSON.parse(utf8.decode(bytes)));
  return decodeLogsProto(bytes);
}

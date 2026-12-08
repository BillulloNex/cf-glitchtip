/**
 * Sentry envelope parsing (https://develop.sentry.dev/sdk/data-model/envelopes/).
 *
 *   {envelope headers}\n
 *   {item headers}\n
 *   payload\n            <- `length` bytes if the item header has length, else up to the next \n
 *   ...
 *
 * Works on bytes: attachment/replay/profile payloads may be binary.
 */

export type Json = Record<string, unknown>;

export interface EnvelopeItem {
  type: string;
  headers: Json;
  payload: Uint8Array;
}

export interface Envelope {
  headers: Json;
  items: EnvelopeItem[];
}

export class EnvelopeError extends Error {}

const strictUtf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
const utf8 = new TextDecoder("utf-8");
const encoder = new TextEncoder();
const NL = 0x0a;

/** Decodes bytes as UTF-8, returning null if they are not valid UTF-8. */
export function decodeUtf8Strict(b: Uint8Array): string | null {
  try {
    return strictUtf8.decode(b);
  } catch {
    return null;
  }
}

function parseJsonLine(bytes: Uint8Array, what: string): Json {
  const text = decodeUtf8Strict(bytes);
  if (text === null) throw new EnvelopeError(`${what} is not valid UTF-8`);
  const trimmed = text.trim();
  if (!trimmed) return {};
  let v: unknown;
  try {
    v = JSON.parse(trimmed);
  } catch {
    throw new EnvelopeError(`${what} is not valid JSON`);
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new EnvelopeError(`${what} must be a JSON object`);
  return v as Json;
}

function indexOfNl(b: Uint8Array, from: number): number {
  const i = b.indexOf(NL, from);
  return i === -1 ? b.length : i;
}

export function parseEnvelope(bytes: Uint8Array, maxItems = 1000): Envelope {
  let pos = 0;
  const headerEnd = indexOfNl(bytes, 0);
  const headers = parseJsonLine(bytes.subarray(0, headerEnd), "envelope header");
  pos = headerEnd + 1;
  const items: EnvelopeItem[] = [];

  while (pos < bytes.length) {
    // Skip blank lines between items.
    if (bytes[pos] === NL || bytes[pos] === 0x0d) {
      pos++;
      continue;
    }
    const lineEnd = indexOfNl(bytes, pos);
    const itemHeaders = parseJsonLine(bytes.subarray(pos, lineEnd), "item header");
    pos = lineEnd + 1;
    const type = typeof itemHeaders.type === "string" ? itemHeaders.type : "";
    if (!type) throw new EnvelopeError("item header has no type");

    let payload: Uint8Array;
    const len = itemHeaders.length;
    if (typeof len === "number" && Number.isInteger(len) && len >= 0) {
      if (pos + len > bytes.length) throw new EnvelopeError(`item ${type} length ${len} exceeds envelope`);
      payload = bytes.subarray(pos, pos + len);
      pos += len;
      // Consume the optional newline after a length-delimited payload.
      if (bytes[pos] === NL) pos++;
    } else {
      const end = indexOfNl(bytes, Math.min(pos, bytes.length));
      payload = bytes.subarray(Math.min(pos, bytes.length), end);
      pos = end + 1;
    }
    items.push({ type, headers: itemHeaders, payload });
    if (items.length > maxItems) throw new EnvelopeError(`envelope has more than ${maxItems} items`);
  }
  return { headers, items };
}

/** Parses an item payload as a JSON object; null if not valid UTF-8 JSON. */
export function itemJson(item: EnvelopeItem): Json | null {
  const text = decodeUtf8Strict(item.payload);
  if (text === null) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null;
  } catch {
    return null;
  }
}

/** Serializes an envelope (used to forward only the kept items through the queue). */
export function serializeEnvelope(env: Envelope): string {
  const parts: string[] = [JSON.stringify(env.headers)];
  for (const item of env.items) {
    const payload = utf8.decode(item.payload);
    const headers = { ...item.headers, length: encoder.encode(payload).byteLength };
    parts.push(JSON.stringify(headers), payload);
  }
  return parts.join("\n") + "\n";
}

/** Wraps a legacy /store/ JSON event in an envelope. */
export function envelopeFromStoreEvent(body: Uint8Array): Envelope {
  let payload = body;
  const text = decodeUtf8Strict(body);
  if (text === null) throw new EnvelopeError("event is not valid UTF-8");
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new EnvelopeError("event is not valid JSON");
  }
  if (!json || typeof json !== "object" || Array.isArray(json)) throw new EnvelopeError("event must be a JSON object");
  const ev = json as Json;
  // Assign the id here so the id returned to the SDK is the one we store.
  if (typeof ev.event_id !== "string" || !ev.event_id) {
    ev.event_id = crypto.randomUUID().replace(/-/g, "");
    payload = encoder.encode(JSON.stringify(ev));
  }
  return { headers: { event_id: ev.event_id }, items: [{ type: "event", headers: { type: "event" }, payload }] };
}

/** Number of records an item represents for rate limiting (log items carry many records). */
export function itemRecordCount(item: EnvelopeItem): number {
  if (item.type === "log" || item.type === "otel_log") {
    const n = item.headers.item_count;
    if (typeof n === "number" && n > 0) return Math.floor(n);
    const j = itemJson(item);
    const arr = j?.items;
    return Array.isArray(arr) ? Math.max(1, arr.length) : 1;
  }
  return 1;
}

/** Item types we store in v1. Everything else is counted and dropped. */
export const STORED_ITEM_TYPES = new Set(["event", "log"]);

/**
 * Ingest-time classification of envelope items: which are kept (events, logs), how many records
 * they carry (for the limiter), and counters for everything dropped.
 */
import { decodeUtf8Strict, itemJson, itemRecordCount, STORED_ITEM_TYPES, type Envelope, type EnvelopeItem } from "./envelope";
import { bump } from "./logs";

export interface Classified {
  kept: Envelope;
  /** events + log records kept (counted against rate limit and item quota). */
  records: number;
  events: number;
  logs: number;
  counts: Record<string, number>;
  /** event_id to return to the SDK. */
  eventId: string | null;
}

/** Item-type names are client-controlled; keep counter names tidy and bounded. */
function typeMetric(type: string): string {
  const t = type.toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 32);
  return `dropped_items.${t || "unknown"}`;
}

export function classifyEnvelope(env: Envelope): Classified {
  const counts: Record<string, number> = {};
  const keptItems: EnvelopeItem[] = [];
  let events = 0;
  let logs = 0;
  let eventId = typeof env.headers.event_id === "string" ? env.headers.event_id : null;

  for (const item of env.items) {
    if (!STORED_ITEM_TYPES.has(item.type)) {
      bump(counts, typeMetric(item.type));
      continue;
    }
    if (item.type === "event") {
      const json = itemJson(item);
      if (!json) {
        bump(counts, decodeUtf8Strict(item.payload) === null ? "dropped_items.binary" : "dropped_items.invalid_event");
        continue;
      }
      if (!eventId && typeof json.event_id === "string") eventId = json.event_id;
      events++;
      keptItems.push(item);
    } else if (item.type === "log") {
      const text = decodeUtf8Strict(item.payload);
      if (text === null) {
        bump(counts, "dropped_items.binary", itemRecordCount(item));
        continue;
      }
      const json = itemJson(item);
      if (!json || !Array.isArray(json.items)) {
        bump(counts, "dropped_items.invalid_log");
        continue;
      }
      logs += json.items.length;
      keptItems.push(item);
    }
  }
  if (events) counts["accepted.events"] = events;
  if (logs) counts["accepted.logs"] = logs;
  return {
    kept: { headers: env.headers, items: keptItems },
    records: events + logs,
    events,
    logs,
    counts,
    eventId,
  };
}

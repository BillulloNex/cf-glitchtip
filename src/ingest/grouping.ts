/**
 * Issue grouping. Deterministic and deliberately simple (see README "Grouping"):
 *
 *  1. If the SDK sent a `fingerprint`, use it. "{{ default }}" inside it expands to the default
 *     components below.
 *  2. Else, if there is an exception: for every exception in the chain, its type plus the
 *     in-app stack frames (module or cleaned filename + function, never line numbers). If no
 *     frame is marked in_app, all frames are used. Without frames: type + normalized value.
 *  3. Else, the message with numbers, UUIDs, hex, emails, IPs and URLs stripped.
 *
 * The issue fingerprint is sha256("v1\n" + components.join("\n")).
 */
import { sha256Hex } from "../lib/util";

type Json = Record<string, any>;

export interface Frame {
  filename?: string;
  abs_path?: string;
  module?: string;
  function?: string;
  in_app?: boolean;
  lineno?: number;
  colno?: number;
}

export interface ExceptionValue {
  type?: string;
  value?: string;
  module?: string;
  stacktrace?: { frames?: Frame[] };
}

const UUID_RE = /\b[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}\b/gi;
const HEX_RE = /\b(?:0x)?[0-9a-f]*\d[0-9a-f]*[a-f][0-9a-f]*\b|\b(?:0x)?[0-9a-f]*[a-f][0-9a-f]*\d[0-9a-f]*\b/gi;
const EMAIL_RE = /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g;
const IP_RE = /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g;
const URL_RE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s'"<>)]+/gi;
const ISO_TS_RE = /\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/g;
const NUM_RE = /\d+(?:\.\d+)?/g;

/** Strips the variable parts of a message so that similar messages group together. */
export function normalizeMessage(msg: string): string {
  return msg
    .slice(0, 2000)
    .replace(URL_RE, "<url>")
    .replace(EMAIL_RE, "<email>")
    .replace(ISO_TS_RE, "<ts>")
    .replace(UUID_RE, "<uuid>")
    .replace(IP_RE, "<ip>")
    .replace(HEX_RE, (m) => (m.length >= 6 ? "<hex>" : m))
    .replace(NUM_RE, "<n>")
    .replace(/\s+/g, " ")
    .trim();
}

/** Filename without origin, query string or content hashes (e.g. chunk-3f2a1b9c.js -> chunk-<hash>.js). */
export function cleanFilename(f: string): string {
  let s = f.replace(/[?#].*$/, "");
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, ""); // origin
  s = s.replace(/^(?:webpack|app|file):\/+/, "/");
  s = s.replace(/[0-9a-f]{8,}/gi, "<hash>");
  s = s.replace(/(?<=[.-])[0-9a-z_-]{6,}(?=\.(?:m?js|cjs|css)$)/i, (m) => (/\d/.test(m) ? "<hash>" : m));
  // Version segments like /node_modules/.pnpm/pkg@1.2.3/ -> pkg@<v>
  s = s.replace(/@\d+\.\d+\.\d+[^/]*/g, "@<v>");
  return s;
}

function frameKey(f: Frame): string {
  const where = f.module || cleanFilename(f.filename || f.abs_path || "") || "?";
  const fn = (f.function || "?").replace(/\s+/g, " ");
  return `${where}:${fn}`;
}

export function exceptionValues(event: Json): ExceptionValue[] {
  const ex = event.exception;
  const values = Array.isArray(ex) ? ex : Array.isArray(ex?.values) ? ex.values : [];
  return values.filter((v: unknown) => v && typeof v === "object");
}

export function framesOf(ex: ExceptionValue): Frame[] {
  const frames = ex.stacktrace?.frames;
  return Array.isArray(frames) ? frames.filter((f) => f && typeof f === "object") : [];
}

export function messageOf(event: Json): string {
  const le = event.logentry ?? (typeof event.message === "object" ? event.message : null);
  if (le && typeof le === "object") {
    if (typeof le.formatted === "string" && le.formatted) return le.formatted;
    if (typeof le.message === "string") return le.message;
  }
  if (typeof event.message === "string") return event.message;
  return "";
}

/** Message template for grouping (prefers the un-interpolated template). */
function messageTemplateOf(event: Json): string {
  const le = event.logentry ?? (typeof event.message === "object" ? event.message : null);
  if (le && typeof le === "object" && typeof le.message === "string" && le.message) return le.message;
  return messageOf(event);
}

export function defaultComponents(event: Json): string[] {
  const values = exceptionValues(event);
  if (values.length > 0) {
    const anyInApp = values.some((v) => framesOf(v).some((f) => f.in_app === true));
    const out: string[] = [];
    for (const v of values) {
      const type = v.type || "Error";
      const frames = framesOf(v).filter((f) => !anyInApp || f.in_app === true);
      if (frames.length > 0) {
        out.push(`type:${type}`, ...frames.map((f) => `frame:${frameKey(f)}`));
      } else {
        out.push(`type:${type}`, `value:${normalizeMessage(v.value ?? "")}`);
      }
    }
    return out;
  }
  const msg = messageTemplateOf(event);
  if (msg) return [`message:${normalizeMessage(msg)}`];
  // Nothing to go on: group by logger + level + culprit.
  return [`logger:${event.logger ?? ""}`, `level:${event.level ?? ""}`, `transaction:${event.transaction ?? ""}`];
}

export function groupingComponents(event: Json): string[] {
  const fp = event.fingerprint;
  if (Array.isArray(fp) && fp.length > 0 && fp.every((x) => typeof x === "string" || typeof x === "number")) {
    const out: string[] = [];
    for (const part of fp.map(String)) {
      if (/^\{\{\s*default\s*\}\}$/.test(part)) out.push(...defaultComponents(event));
      else out.push(`fp:${part}`);
    }
    return out;
  }
  return defaultComponents(event);
}

export async function fingerprintOf(event: Json): Promise<string> {
  return sha256Hex(`v1\n${groupingComponents(event).join("\n")}`);
}

export async function issueIdFor(projectId: number, fingerprint: string): Promise<string> {
  return (await sha256Hex(`${projectId}:${fingerprint}`)).slice(0, 16);
}

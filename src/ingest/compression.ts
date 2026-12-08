/**
 * Request body decompression with a hard cap on output size (zip-bomb safe).
 *
 * Honors Content-Encoding (gzip, x-gzip, deflate, br, identity) and also sniffs bodies that
 * are compressed but not labelled (gzip magic, zlib header, and brotli as a last resort for
 * bodies that don't look like text).
 */
import * as zlib from "node:zlib";

export class BodyTooLargeError extends Error {
  constructor(readonly limit: number) {
    super(`decompressed body exceeds ${limit} bytes`);
  }
}

export class DecompressError extends Error {}

function isGzip(b: Uint8Array): boolean {
  return b.length >= 2 && b[0] === 0x1f && b[1] === 0x8b;
}

function isZlib(b: Uint8Array): boolean {
  return b.length >= 2 && (b[0]! & 0x0f) === 8 && ((b[0]! << 8) | b[1]!) % 31 === 0;
}

/** True if the first non-whitespace byte looks like the start of an envelope/JSON/protobuf-less text. */
function looksLikeText(b: Uint8Array): boolean {
  for (let i = 0; i < Math.min(b.length, 64); i++) {
    const c = b[i]!;
    if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) continue;
    return c === 0x7b /* { */ || c === 0x5b /* [ */;
  }
  return b.length === 0;
}

function isTooLarge(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  return e?.code === "ERR_BUFFER_TOO_LARGE" || /too large|maxOutputLength|buffer/i.test(e?.message ?? "");
}

function run(kind: "gzip" | "deflate" | "br", body: Uint8Array, max: number): Uint8Array {
  const opts = { maxOutputLength: max };
  try {
    const out =
      kind === "gzip"
        ? zlib.gunzipSync(body, opts)
        : kind === "deflate"
          ? zlib.inflateSync(body, opts)
          : zlib.brotliDecompressSync(body, opts);
    if (out.byteLength > max) throw new BodyTooLargeError(max);
    return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  } catch (err) {
    if (err instanceof BodyTooLargeError) throw err;
    if (isTooLarge(err)) throw new BodyTooLargeError(max);
    throw new DecompressError(`${kind} decode failed: ${(err as Error)?.message ?? err}`);
  }
}

/**
 * Decompresses body according to the declared encoding, falling back to sniffing.
 * Nested encodings ("gzip, br") are applied right-to-left as per RFC 9110.
 */
export function decompressBody(body: Uint8Array, contentEncoding: string | null | undefined, max: number): Uint8Array {
  let data = body;
  const declared = (contentEncoding ?? "")
    .toLowerCase()
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s && s !== "identity");

  for (const enc of declared.reverse()) {
    if (enc === "gzip" || enc === "x-gzip") {
      // Some clients label deflate/zlib as gzip and vice versa; trust the bytes.
      data = run(isGzip(data) ? "gzip" : isZlib(data) ? "deflate" : "gzip", data, max);
    } else if (enc === "deflate") {
      data = isGzip(data) ? run("gzip", data, max) : isZlib(data) ? run("deflate", data, max) : rawDeflate(data, max);
    } else if (enc === "br") {
      data = run("br", data, max);
    } else if (enc === "zstd") {
      throw new DecompressError("zstd is not supported");
    } else {
      throw new DecompressError(`unsupported content-encoding: ${enc}`);
    }
  }

  // Unlabelled compression (or a mislabelled body): sniff.
  if (declared.length === 0) {
    if (isGzip(data)) data = run("gzip", data, max);
    else if (isZlib(data) && !looksLikeText(data)) data = run("deflate", data, max);
    else if (!looksLikeText(data) && data.length > 0) {
      try {
        const out = run("br", data, max);
        if (looksLikeText(out)) data = out;
      } catch (err) {
        if (err instanceof BodyTooLargeError) throw err;
        // Not brotli either; leave as-is and let the parser reject it.
      }
    }
  }
  if (data.byteLength > max) throw new BodyTooLargeError(max);
  return data;
}

function rawDeflate(body: Uint8Array, max: number): Uint8Array {
  try {
    const out = zlib.inflateRawSync(body, { maxOutputLength: max });
    return new Uint8Array(out.buffer, out.byteOffset, out.byteLength);
  } catch (err) {
    if (isTooLarge(err)) throw new BodyTooLargeError(max);
    throw new DecompressError(`deflate decode failed: ${(err as Error)?.message ?? err}`);
  }
}

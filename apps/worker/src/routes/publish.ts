import {
  badRequest,
  MAX_JSON_DEPTH,
  MAX_PUBLISH_BODY_BYTES,
  type PackageName,
  payloadTooLarge,
  publish,
} from "@minpm/registry-core";
import type { RequestContext } from "../context.ts";
import { jsonResponse } from "../http.ts";

/**
 * `npm publish` PUT (§4.3, §5.1).
 *
 * Checks size (`MAX_PUBLISH_BODY_BYTES`) and JSON nesting (`MAX_JSON_DEPTH`) before loading the body into memory (§10.2).
 * Tarball and manifest validation and storage are done by registry-core's `publish()`. Those errors are rethrown as-is.
 */
export async function publishPackage(ctx: RequestContext, pkg: PackageName): Promise<Response> {
  const request = ctx.request;
  assertDeclaredLength(request.headers.get("content-length"));
  if (request.body === null) {
    throw badRequest("publish body is required");
  }
  const bytes = await readBounded(request.body, MAX_PUBLISH_BODY_BYTES);
  assertJsonDepth(bytes, MAX_JSON_DEPTH);

  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    throw badRequest("publish body is not valid UTF-8 JSON");
  }

  await publish(ctx.deps, { pkg, body });
  return jsonResponse({ ok: true });
}

/** If Content-Length is present, checks its form and limit before reading the body. Missing or false values are still stopped by `readBounded`. */
function assertDeclaredLength(header: string | null): void {
  if (header === null) {
    return;
  }
  if (!/^\d+$/.test(header)) {
    throw badRequest("invalid content-length");
  }
  if (Number(header) > MAX_PUBLISH_BODY_BYTES) {
    throw payloadTooLarge(`publish body exceeds ${MAX_PUBLISH_BODY_BYTES} bytes`);
  }
}

/** Cancels the stream and returns 413 as soon as the accumulated length exceeds the limit. Does not use an API that reads everything with no limit. */
async function readBounded(body: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      throw payloadTooLarge(`publish body exceeds ${limit} bytes`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const OPEN = [0x7b, 0x5b]; // { [
const CLOSE = [0x7d, 0x5d]; // } ]

/**
 * Counts `{`/`[` nesting depth before parsing. Brackets and escapes inside strings are not counted.
 * UTF-8 multibyte sequences do not overlap ASCII bytes, so a byte scan is enough.
 */
function assertJsonDepth(bytes: Uint8Array, max: number): void {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (const byte of bytes) {
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (byte === BACKSLASH) {
        escaped = true;
      } else if (byte === QUOTE) {
        inString = false;
      }
    } else if (byte === QUOTE) {
      inString = true;
    } else if (OPEN.includes(byte)) {
      depth++;
      if (depth > max) {
        throw badRequest(`publish body nesting exceeds ${max} levels`);
      }
    } else if (CLOSE.includes(byte)) {
      depth--;
    }
  }
}

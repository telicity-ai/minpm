import {
  type ByteRange,
  getTarball,
  type PackageName,
  RegistryError,
  type TarballResult,
  versionFromTarballFilename,
} from "@minpm/registry-core";
import type { RequestContext } from "../context.ts";
import { errorResponse } from "../http.ts";
import { ifNoneMatchHits } from "./packument.ts";

const PRIVATE_NO_STORE = "private, no-store";

/**
 * GET/HEAD tarball streaming (§4.1).
 *
 * Takes only the version part of the filename and passes it to the usecase as-is. A filename that is not this package's form is 404.
 * The version format is not checked. Only AVAILABLE versions are looked up (otherwise 404), so a bad version is the same 404.
 * Versions are not inferred from an R2 listing (§3.1).
 */
export async function tarball(ctx: RequestContext, pkg: PackageName, filename: string): Promise<Response> {
  const version = versionFromTarballFilename(pkg, filename);
  if (version === null) {
    return errorResponse(404, "not found");
  }
  const isHead = ctx.request.method === "HEAD";
  // Range is not applied to HEAD.
  const range = isHead ? undefined : parseRange(ctx.request.headers);
  let result: TarballResult | null;
  try {
    result = await getTarball(ctx.deps, { pkg, version, ...(range ? { range } : {}) });
  } catch (error) {
    if (range !== undefined && error instanceof RegistryError && error.status === 416) {
      return unsatisfiableRange(ctx, pkg, version, error);
    }
    throw error;
  }
  if (result === null) {
    return errorResponse(404, "not found");
  }

  const etag = normalizeEtag(result.etag);
  const baseHeaders: Record<string, string> = { etag, "cache-control": PRIVATE_NO_STORE };

  // A conditional request (304) takes priority over Range. An unsatisfiable Range is handled in the same order by unsatisfiableRange().
  if (ifNoneMatchHits(ctx.request.headers.get("if-none-match"), etag)) {
    await result.body.cancel();
    return new Response(null, { status: 304, headers: baseHeaders });
  }

  const headers = new Headers({
    ...baseHeaders,
    "content-type": "application/octet-stream",
    "accept-ranges": "bytes",
  });

  if (isHead) {
    // The usecase contract has no head-only path, so the object is opened and then closed.
    await result.body.cancel();
    headers.set("content-length", String(result.sizeBytes));
    return new Response(null, { status: 200, headers });
  }
  return streamResponse(result, headers);
}

/**
 * The usecase throws 416 before opening the blob, so `RegistryError` has neither size nor ETag.
 * For RFC 9110's 416 `Content-Range` (`*` and the full size after `bytes`) and If-None-Match priority, only this rare error path
 * opens the object once more without Range, reads the size and ETag, and closes the body immediately.
 */
async function unsatisfiableRange(
  ctx: RequestContext,
  pkg: PackageName,
  version: string,
  error: RegistryError,
): Promise<Response> {
  const full = await getTarball(ctx.deps, { pkg, version });
  if (full === null) {
    return errorResponse(404, "not found");
  }
  await full.body.cancel();
  const etag = normalizeEtag(full.etag);
  if (ifNoneMatchHits(ctx.request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers: { etag, "cache-control": PRIVATE_NO_STORE } });
  }
  return errorResponse(416, error.message, {
    "content-range": `bytes */${full.sizeBytes}`,
    "accept-ranges": "bytes",
  });
}

function streamResponse(result: TarballResult, headers: Headers): Response {
  if (result.range) {
    const { offset, length } = result.range;
    headers.set("content-range", `bytes ${offset}-${offset + length - 1}/${result.sizeBytes}`);
    headers.set("content-length", String(length));
    return new Response(result.body, { status: 206, headers });
  }
  headers.set("content-length", String(result.sizeBytes));
  return new Response(result.body, { status: 200, headers });
}

/** Wraps an etag that does not start with a quote or `W/"` in the strong ETag form `"…"`. */
function normalizeEtag(etag: string): string {
  return etag.startsWith('"') || etag.startsWith('W/"') ? etag : `"${etag}"`;
}

/**
 * Accepts only a single `bytes=a-b`, `bytes=a-`, or `bytes=-n`. Any other value (malformed, multiple ranges, another unit, b < a)
 * and any request with `If-Range` ignores Range and returns the whole body as 200 (RFC 9110 §14.2).
 * If-Range is always ignored because the validator cannot be compared ahead of time.
 */
function parseRange(headers: Headers): ByteRange | undefined {
  const value = headers.get("range");
  if (value === null || headers.has("if-range")) {
    return undefined;
  }
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (match === null) {
    return undefined;
  }
  const [, first = "", last = ""] = match;
  if (first === "" && last === "") {
    return undefined;
  }
  // A value past the safe-integer range is treated as malformed and Range is ignored.
  const a = first === "" ? undefined : Number(first);
  const b = last === "" ? undefined : Number(last);
  if ((a !== undefined && !Number.isSafeInteger(a)) || (b !== undefined && !Number.isSafeInteger(b))) {
    return undefined;
  }
  if (a === undefined) {
    return { suffix: b as number };
  }
  if (b === undefined) {
    return { offset: a };
  }
  const offset = a;
  const end = b;
  return end < offset ? undefined : { offset, length: end - offset + 1 };
}

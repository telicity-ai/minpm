import {
  ABBREVIATED_PACKUMENT_MEDIA_TYPE,
  getPackument,
  getVersionManifest,
  type PackageName,
  type PackumentFormat,
} from "@minpm/registry-core";
import type { RequestContext } from "../context.ts";
import { errorResponse, jsonResponse } from "../http.ts";

const PRIVATE_NO_STORE = "private, no-store";

export async function packument(ctx: RequestContext, pkg: PackageName): Promise<Response> {
  const format = negotiateFormat(ctx.request);
  const result = await getPackument(ctx.deps, { pkg, format, registryUrl: ctx.registryUrl });
  if (result === null) {
    return errorResponse(404, "not found");
  }
  // The same URL returns different representations by Accept, so always Vary: Accept (§4.2).
  if (ifNoneMatchHits(ctx.request.headers.get("if-none-match"), result.etag)) {
    return new Response(null, {
      status: 304,
      headers: { etag: result.etag, vary: "Accept", "cache-control": PRIVATE_NO_STORE },
    });
  }
  // jsonResponse pins content-type to application/json, so the abbreviated response is built directly.
  return new Response(JSON.stringify(result.document), {
    headers: {
      "content-type": format === "abbreviated" ? ABBREVIATED_PACKUMENT_MEDIA_TYPE : "application/json",
      etag: result.etag,
      "last-modified": result.lastModified.toUTCString(),
      vary: "Accept",
      "cache-control": PRIVATE_NO_STORE,
    },
  });
}

export async function versionManifest(ctx: RequestContext, pkg: PackageName, version: string): Promise<Response> {
  const doc = await getVersionManifest(ctx.deps, {
    pkg,
    version,
    registryUrl: ctx.registryUrl,
  });
  return doc === null ? errorResponse(404, "not found") : jsonResponse(doc);
}

function negotiateFormat(request: Request): PackumentFormat {
  const accept = request.headers.get("accept") ?? "";
  return accept.includes(ABBREVIATED_PACKUMENT_MEDIA_TYPE) ? "abbreviated" : "full";
}

/** Whether `If-None-Match` matches etag by weak comparison (RFC 9110 §13.1.2). Supports comma lists and `*`. */
export function ifNoneMatchHits(header: string | null, etag: string): boolean {
  if (header === null) {
    return false;
  }
  const strip = (tag: string) => tag.trim().replace(/^W\//, "");
  const target = strip(etag);
  return header.split(",").some((candidate) => {
    const tag = strip(candidate);
    return tag === "*" || tag === target;
  });
}

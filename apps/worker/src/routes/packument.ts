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
  // 같은 URL이 Accept에 따라 다른 표현을 내므로 항상 Vary: Accept (§4.2).
  if (ifNoneMatchHits(ctx.request.headers.get("if-none-match"), result.etag)) {
    return new Response(null, {
      status: 304,
      headers: { etag: result.etag, vary: "Accept", "cache-control": PRIVATE_NO_STORE },
    });
  }
  // jsonResponse는 content-type을 application/json으로 고정하므로 축약 응답은 직접 만든다.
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

/** `If-None-Match`가 etag와 약한 비교(RFC 9110 §13.1.2)로 일치하는지. 쉼표 목록과 `*`를 지원한다. */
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

import {
  ABBREVIATED_PACKUMENT_MEDIA_TYPE,
  getPackument,
  getVersionManifest,
  type PackageName,
  type PackumentFormat,
} from "@minpm/registry-core";
import type { RequestContext } from "../context.ts";
import { errorResponse, jsonResponse } from "../http.ts";

export async function packument(ctx: RequestContext, pkg: PackageName): Promise<Response> {
  const result = await getPackument(ctx.deps, {
    pkg,
    format: negotiateFormat(ctx.request),
    registryUrl: ctx.registryUrl,
  });
  // TODO(M1): 축약 packument의 content-type, result.etag 기반 ETag와 If-None-Match → 304 (§4.2)
  return result === null ? errorResponse(404, "not found") : jsonResponse(result.document);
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

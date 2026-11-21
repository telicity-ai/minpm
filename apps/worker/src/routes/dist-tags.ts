import { listDistTags, notImplemented, type PackageName, removeDistTag } from "@minpm/registry-core";
import type { RequestContext } from "../context.ts";
import { jsonResponse } from "../http.ts";

export async function getDistTags(ctx: RequestContext, pkg: PackageName): Promise<Response> {
  return jsonResponse(await listDistTags(ctx.deps, pkg));
}

/** TODO(M1): npm sends a JSON string version (`"1.2.3"`) as the body. Parse it with a size limit. */
export async function putDistTag(_ctx: RequestContext, _pkg: PackageName, _tag: string): Promise<Response> {
  throw notImplemented("dist-tag set");
}

export async function deleteDistTag(ctx: RequestContext, pkg: PackageName, tag: string): Promise<Response> {
  await removeDistTag(ctx.deps, pkg, tag);
  return jsonResponse({ ok: true });
}

import { listDistTags, notImplemented, type PackageName, removeDistTag } from "@minpm/registry-core";
import type { RequestContext } from "../context.ts";
import { jsonResponse } from "../http.ts";

export async function getDistTags(ctx: RequestContext, pkg: PackageName): Promise<Response> {
  return jsonResponse(await listDistTags(ctx.deps, pkg));
}

/** TODO(M1): npm은 본문으로 JSON 문자열 버전(`"1.2.3"`)을 보낸다. 크기 상한을 두고 파싱한다. */
export async function putDistTag(_ctx: RequestContext, _pkg: PackageName, _tag: string): Promise<Response> {
  throw notImplemented("dist-tag set");
}

export async function deleteDistTag(ctx: RequestContext, pkg: PackageName, tag: string): Promise<Response> {
  await removeDistTag(ctx.deps, pkg, tag);
  return jsonResponse({ ok: true });
}

import { unauthorized } from "@minpm/registry-core";
import type { RequestContext } from "../context.ts";
import { jsonResponse } from "../http.ts";

/** `{ "username": <principal.label> }`. label이 없으면 토큰 공개 id를 쓴다 (§4.1). 소유: F3. */
export async function whoami(ctx: RequestContext): Promise<Response> {
  if (ctx.principal === null) {
    // 라우트가 `permission: "read"`라 게이트를 지나면 principal이 있다. 없으면 fail-closed로 닫는다.
    throw unauthorized();
  }
  return jsonResponse({ username: ctx.principal.label ?? ctx.principal.tokenId });
}

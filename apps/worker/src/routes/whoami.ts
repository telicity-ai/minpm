import { unauthorized } from "@minpm/registry-core";
import type { RequestContext } from "../context.ts";
import { jsonResponse } from "../http.ts";

/** `{ "username": <principal.label> }`. If label is missing, the token's public id is used (§4.1). Owner: F3. */
export async function whoami(ctx: RequestContext): Promise<Response> {
  if (ctx.principal === null) {
    // The route is `permission: "read"`, so a principal exists after the gate. If not, fail closed.
    throw unauthorized();
  }
  return jsonResponse({ username: ctx.principal.label ?? ctx.principal.tokenId });
}

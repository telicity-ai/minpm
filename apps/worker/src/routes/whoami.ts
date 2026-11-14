import { notImplemented } from "@minpm/registry-core";
import type { RequestContext } from "../context.ts";

/** `{ "username": <principal.label> }`. label이 없으면 토큰 공개 id를 쓴다 (§4.1). 소유: F3. */
export async function whoami(_ctx: RequestContext): Promise<Response> {
  throw notImplemented("whoami");
}

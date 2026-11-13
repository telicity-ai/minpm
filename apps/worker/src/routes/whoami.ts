import { notImplemented } from "@minpm/registry-core";
import type { RequestContext } from "../context.ts";

/** TODO(P1): 인증된 토큰의 label을 `{ "username": ... }`로 돌려준다 (§4.1). */
export async function whoami(_ctx: RequestContext): Promise<Response> {
  throw notImplemented("whoami");
}

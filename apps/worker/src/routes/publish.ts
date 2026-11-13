import { notImplemented, type PackageName } from "@minpm/registry-core";
import type { RequestContext } from "../context.ts";

/**
 * `npm publish` PUT (§4.3, §5.1).
 *
 * TODO(M1): 본문을 읽기 전에 Content-Length와 스트리밍 상한(MAX_TARBALL_BYTES 기준)을 검사한 뒤
 *   registry-core의 publish()에 넘긴다. 과도한 JSON 중첩도 거부한다 (§10.2).
 */
export async function publishPackage(_ctx: RequestContext, _pkg: PackageName): Promise<Response> {
  throw notImplemented("publish");
}

import { notImplemented, type PackageName } from "@minpm/registry-core";
import type { RequestContext } from "../context.ts";

/**
 * GET/HEAD tarball 스트리밍 (§4.1).
 *
 * TODO(M1): versionFromTarballFilename()으로 버전을 꺼내 SemVer를 검사하고, D1의 blob_key로 R2 객체를 찾는다.
 *   R2 목록으로 버전을 추론하지 않는다 (§3.1). Range는 조건부로 지원한다.
 */
export async function tarball(_ctx: RequestContext, _pkg: PackageName, _filename: string): Promise<Response> {
  throw notImplemented("tarball download");
}

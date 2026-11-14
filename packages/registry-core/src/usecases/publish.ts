import { notImplemented } from "../domain/errors.ts";
import type { PackageName } from "../domain/package-name.ts";
import type { RegistryDeps } from "./deps.ts";

export interface PublishInput {
  /** URL 경로에서 꺼내 신규 패키지 규칙으로 검증한 이름 */
  pkg: PackageName;
  /** `npm publish`가 보낸 PUT 본문 (manifest + base64 `_attachments`) (§4.3) */
  body: unknown;
}

export interface PublishResult {
  packageName: string;
  version: string;
}

/**
 * 게시 상태 기계 (§5.1).
 *
 * 1. Authorize — 호출자가 publish 권한과 private scope를 검사한 뒤 호출한다.
 * 2. Validate  — 경로/이름/버전 일치, SemVer, attachment, SHA-512, 용량, 압축 구조
 * 3. Reserve   — metadata.reserveVersion: STAGING + lease, UNIQUE 충돌은 409
 * 4. Store     — blobs.putIfAbsent: `blobs/sha512/<hex>.tgz`, 기존 객체면 무결성·크기 검증
 * 5. Commit    — metadata.commitVersion: AVAILABLE + dist-tag
 * 6. Respond   — 커밋 이후에만 성공을 반환한다
 *
 * TODO(M1): 클라이언트가 manifest에 넣어 보낸 dist.tarball은 저장하지 않는다.
 *   tarball URL은 조회할 때마다 tarballUrl()로 다시 만든다 (§3.1).
 */
export async function publish(_deps: RegistryDeps, _input: PublishInput): Promise<PublishResult> {
  throw notImplemented("publish");
}

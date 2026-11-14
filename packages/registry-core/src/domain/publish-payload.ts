import { notImplemented } from "./errors.ts";
import type { PackageName } from "./package-name.ts";

/** 검증을 통과한 게시 요청 (§5.1 Validate의 결과). */
export interface ValidatedPublish {
  version: string;
  /** `dist.tarball`과 클라이언트가 보낸 dist 필드를 뺀 manifest. 저장하는 값이다 (§3.1). */
  manifest: Record<string, unknown>;
  /** 압축된 tarball 원본 바이트 */
  tarball: Uint8Array;
  /** SRI SHA-512 (`sha512-<base64>`) */
  integrity: string;
  /** hex SHA-1 */
  shasum: string;
  /** 보통 `["latest"]`. 클라이언트의 `dist-tags`에서 가져온다. */
  distTags: string[];
}

/**
 * `npm publish` PUT 본문(manifest + base64 `_attachments`)을 검증한다 (§4.3, §5.1).
 * 경로의 이름·본문의 이름·attachment 파일명 일치, SemVer, attachment 1개, base64, 크기 상한(`MAX_TARBALL_BYTES`),
 * 클라이언트가 보낸 integrity/shasum 일치, gzip·tar 구조(압축폭탄, 경로 이탈)를 확인한다.
 * 실패는 RegistryError(400/413)로 던진다.
 */
export async function validatePublishPayload(_pkg: PackageName, _body: unknown): Promise<ValidatedPublish> {
  throw notImplemented("publish payload validation");
}

/** 저장소 키 `blobs/sha512/<hex>.tgz`. SRI 값에서 만든다. 어댑터는 이 키를 해석하지 않는다. */
export function blobKeyForIntegrity(_integrity: string): string {
  throw notImplemented("blob key");
}

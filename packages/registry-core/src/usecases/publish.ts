import { ReservationLostError, VersionConflictError } from "@minpm/storage-ports";
import { conflict, RegistryError } from "../domain/errors.ts";
import { STAGING_LEASE_MS } from "../domain/limits.ts";
import type { PackageName } from "../domain/package-name.ts";
import { blobKeyForIntegrity, validatePublishPayload } from "../domain/publish-payload.ts";
import type { RegistryDeps } from "./deps.ts";

export interface PublishInput {
  /** URL 경로에서 꺼내 신규 패키지 규칙으로 검증한 이름 */
  pkg: PackageName;
  /** `npm publish`가 보낸 PUT 본문 (manifest + base64 `_attachments`) (§4.3). 크기·중첩 상한은 라우트가 파싱 전에 검사한다. */
  body: unknown;
}

export interface PublishResult {
  packageName: string;
  version: string;
  distTags: string[];
}

/**
 * 게시 상태 기계 (§5.1). 오류는 RegistryError로 던진다.
 *
 * 1. Authorize — 호출자(routing 게이트)가 publish 권한과 scope를 이미 검사했다.
 * 2. Validate  — `validatePublishPayload()`: 400/413. 저장소에 아무것도 쓰기 전에 끝낸다.
 * 3. Reserve   — metadata.reserveVersion: VersionConflictError → 409 (INV-1). 임대는 `STAGING_LEASE_MS`.
 *                다른 오류는 그대로 던진다(라우트가 5xx로 바꾼다).
 * 4. Store     — blobs.putIfAbsent(`blobKeyForIntegrity()`): `exists`이면 head의 integrity·크기가 같은지 확인하고 다르면 500.
 *                실패하면 STAGING을 그대로 두고 오류를 던진다 (임대 만료 후 재예약 또는 reconcile).
 * 5. Commit    — metadata.commitVersion(distTags): ReservationLostError → 409. usecase 안에서 재시도하지 않는다.
 * 6. Respond   — 커밋 이후에만 성공을 반환한다.
 *
 * manifest에 클라이언트가 넣은 dist.tarball은 저장하지 않는다. tarball URL은 조회할 때마다 `tarballUrl()`로 만든다 (§3.1).
 * 새 패키지의 visibility는 `private`이다 (ADR-03).
 */
export async function publish(deps: RegistryDeps, input: PublishInput): Promise<PublishResult> {
  const { pkg } = input;
  const now = deps.now ?? (() => new Date());
  const { version, manifest, tarball, integrity, shasum, distTags } = await validatePublishPayload(pkg, input.body);
  const key = blobKeyForIntegrity(integrity);

  let reservationId: string;
  try {
    const reservation = await deps.metadata.reserveVersion({
      packageName: pkg.name,
      version,
      visibility: "private",
      manifest,
      blob: { key, integrity, shasum, sizeBytes: tarball.byteLength },
      now: now(),
      leaseMs: STAGING_LEASE_MS,
    });
    reservationId = reservation.reservationId;
  } catch (error) {
    if (error instanceof VersionConflictError) {
      throw conflict(`${pkg.name}@${version} already exists or is being published`);
    }
    throw error;
  }

  const stored = await deps.blobs.putIfAbsent(key, tarball, {
    integrity,
    sizeBytes: tarball.byteLength,
    contentType: "application/octet-stream",
  });
  // 키가 SHA-512라서 같은 키의 객체는 같은 내용이어야 한다. 다르면 저장소가 오염된 것이다.
  if (
    stored.status === "exists" &&
    (stored.head.sizeBytes !== tarball.byteLength || stored.head.integrity !== integrity)
  ) {
    throw new RegistryError(500, `stored blob ${key} does not match the uploaded tarball`);
  }

  try {
    await deps.metadata.commitVersion({ reservationId, packageName: pkg.name, version, distTags, now: now() });
  } catch (error) {
    if (error instanceof ReservationLostError) {
      throw conflict(`the publish reservation for ${pkg.name}@${version} expired or was taken over`);
    }
    throw error;
  }

  return { packageName: pkg.name, version, distTags };
}

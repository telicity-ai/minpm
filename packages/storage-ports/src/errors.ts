/**
 * 저장소 포트가 던지는 오류. usecases가 잡아 `RegistryError`(HTTP 상태)로 바꾼다.
 * 어댑터는 저장소 고유 오류(D1 UNIQUE 위반, R2 오류 등)를 그대로 던지지 않고 아래 오류로 변환한다.
 * 여기 없는 오류(네트워크, 저장소 장애 등)는 그대로 던져도 되며 usecases는 5xx로 처리한다.
 */

/** 같은 (package, version)이 이미 게시되었거나 다른 게시가 진행 중이다 (§5.1 Reserve, INV-1). */
export class VersionConflictError extends Error {
  override readonly name = "VersionConflictError";

  constructor(
    readonly packageName: string,
    readonly version: string,
  ) {
    super(`${packageName}@${version} already exists`);
  }
}

/** commit 시 reservation이 없거나 임대가 만료되어 다른 상태로 바뀌었다 (§5.2). */
export class ReservationLostError extends Error {
  override readonly name = "ReservationLostError";

  constructor(readonly reservationId: string) {
    super(`reservation ${reservationId} is no longer active`);
  }
}

/** 패키지가 없거나 AVAILABLE 버전이 하나도 없다. */
export class PackageNotFoundError extends Error {
  override readonly name = "PackageNotFoundError";

  constructor(readonly packageName: string) {
    super(`package ${packageName} was not found`);
  }
}

/** dist-tag의 대상 버전이 없거나 AVAILABLE이 아니다 (INV-3). */
export class VersionNotAvailableError extends Error {
  override readonly name = "VersionNotAvailableError";

  constructor(
    readonly packageName: string,
    readonly version: string,
  ) {
    super(`${packageName}@${version} is not available`);
  }
}

/** BlobStore에 넘긴 본문의 크기나 SHA-512가 attrs와 다르다. 아무것도 기록하지 않는다 (INV-2). */
export class BlobIntegrityError extends Error {
  override readonly name = "BlobIntegrityError";

  constructor(
    readonly key: string,
    reason: string,
  ) {
    super(`blob ${key} failed integrity check: ${reason}`);
  }
}

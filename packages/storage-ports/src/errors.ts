/** 같은 (package, version)이 이미 예약·게시되어 있다 (§5.1 Reserve, INV-1). */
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

/**
 * Errors thrown by storage ports. Usecases catch them and map them to `RegistryError` (HTTP status).
 * Adapters must not throw store-specific errors (D1 UNIQUE violations, R2 errors, and so on) as-is; convert them to the errors below.
 * Errors not listed here (network, store outage, and so on) may be thrown as-is; usecases treat them as 5xx.
 */

/** The same (package, version) is already published, or another publish is in progress (§5.1 Reserve, INV-1). */
export class VersionConflictError extends Error {
  override readonly name = "VersionConflictError";

  constructor(
    readonly packageName: string,
    readonly version: string,
  ) {
    super(`${packageName}@${version} already exists`);
  }
}

/** On commit, the reservation is gone or the lease expired and the row moved to another state (§5.2). */
export class ReservationLostError extends Error {
  override readonly name = "ReservationLostError";

  constructor(readonly reservationId: string) {
    super(`reservation ${reservationId} is no longer active`);
  }
}

/** The package is missing, or it has no AVAILABLE version. */
export class PackageNotFoundError extends Error {
  override readonly name = "PackageNotFoundError";

  constructor(readonly packageName: string) {
    super(`package ${packageName} was not found`);
  }
}

/** The dist-tag target version is missing or not AVAILABLE (INV-3). */
export class VersionNotAvailableError extends Error {
  override readonly name = "VersionNotAvailableError";

  constructor(
    readonly packageName: string,
    readonly version: string,
  ) {
    super(`${packageName}@${version} is not available`);
  }
}

/** The body passed to BlobStore differs from attrs in size or SHA-512. Nothing is recorded (INV-2). */
export class BlobIntegrityError extends Error {
  override readonly name = "BlobIntegrityError";

  constructor(
    readonly key: string,
    reason: string,
  ) {
    super(`blob ${key} failed integrity check: ${reason}`);
  }
}

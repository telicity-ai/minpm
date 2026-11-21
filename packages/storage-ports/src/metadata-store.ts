/**
 * Source-of-truth contract for mutable package, version, and dist-tag state (§2.3, §3.2, ADR-02).
 *
 * Publish proceeds reserveVersion (STAGING) → BlobStore write → commitVersion (AVAILABLE) (§5.1).
 * Read methods expose only AVAILABLE versions (INV-2, INV-3). A version does not change after it becomes AVAILABLE.
 *
 * This contract is verified by `metadataStoreContract` in `@minpm/protocol-tests/contract`. Adapters must pass that suite.
 * The caller passes time as `now`. The store does not read its own clock, so lease expiry can be tested deterministically.
 */
export interface MetadataStore {
  /**
   * Creates a STAGING version. If the package row is missing, creates it in the same atomic operation (visibility applies only on first create).
   *
   * When a (package, version) row already exists (INV-1):
   *   - AVAILABLE                         → VersionConflictError
   *   - STAGING with a lease still valid  → VersionConflictError (another publish is in progress)
   *   - STAGING with an expired lease (`<= now`), or FAILED → take over that row as a new reservation.
   *       Replace manifest, blob, and lease with the new values and issue a new reservationId. The row was never exposed, so this does not break immutability.
   *       (Interim default for the open decision "republish a FAILED version". See docs/plan/m1.md)
   * Concurrent calls: one succeeds and the rest get VersionConflictError.
   */
  reserveVersion(input: PublishReservation): Promise<Reservation>;
  /**
   * Atomically transitions STAGING → AVAILABLE and writes dist-tags (R9).
   *
   * - If reservationId matches the row's reservation and the row is STAGING, commit. An expired lease can still commit if the row has not been taken over.
   * - If it is already AVAILABLE with the same reservationId, change nothing and succeed (retry after a dropped response, idempotent).
   * - If the row is missing, was taken over under another reservationId, or is FAILED, ReservationLostError.
   * - Move each tag in distTags to this version. Set the package updatedAt to `now`.
   */
  commitVersion(input: PublishCommit): Promise<void>;
  /** The package, every AVAILABLE version, and dist-tags. Null if the package is missing or has no AVAILABLE version. */
  resolvePackage(name: string): Promise<PackageMetadata | null>;
  /** One AVAILABLE version. Null if missing or not AVAILABLE. Source of blob_key for a tarball read (§3.1). */
  resolveVersion(name: string, version: string): Promise<VersionRecord | null>;
  /**
   * Moves a dist-tag (version) or deletes it (null).
   *
   * - PackageNotFoundError if the package is missing. VersionNotAvailableError if the target version is missing or not AVAILABLE (INV-3).
   * - Deleting a missing tag is not an error (idempotent). updatedAt does not change in that case.
   * - If something actually changed, set the package updatedAt to `now`.
   */
  updateTag(input: TagUpdate): Promise<void>;
  // TODO(M3): reconcile methods such as listing lease-expired STAGING and transitioning to FAILED (§5.2)
}

export type VersionStatus = "STAGING" | "AVAILABLE" | "FAILED";

export type PackageVisibility = "private" | "public";

/** Verified info for the tarball to publish (§5.1 Validate result) */
export interface BlobRef {
  key: string;
  /** SRI SHA-512 (`dist.integrity`) */
  integrity: string;
  /** hex SHA-1 (`dist.shasum`) */
  shasum: string;
  sizeBytes: number;
}

export interface PublishReservation {
  packageName: string;
  version: string;
  visibility: PackageVisibility;
  /** Manifest for packument `versions[version]`. Do not include dist.tarball (§3.1). */
  manifest: Record<string, unknown>;
  blob: BlobRef;
  /** Reservation time. The basis for deciding lease expiry. */
  now: Date;
  leaseMs: number;
}

export interface Reservation {
  reservationId: string;
  /** `now + leaseMs` */
  leaseExpiresAt: Date;
}

export interface PublishCommit {
  reservationId: string;
  packageName: string;
  version: string;
  /** Dist-tags to point at this version as part of the commit (usually `latest`) */
  distTags: string[];
  now: Date;
}

export interface PackageMetadata {
  name: string;
  visibility: PackageVisibility;
  createdAt: Date;
  /** Metadata revision. Updated on every version commit or dist-tag change. Used to compute the packument ETag (§4.2). */
  updatedAt: Date;
  /** AVAILABLE versions only. Ascending publishedAt. */
  versions: VersionRecord[];
  /** tag → version */
  distTags: Record<string, string>;
}

export interface VersionRecord {
  version: string;
  blob: BlobRef;
  manifest: Record<string, unknown>;
  publishedAt: Date;
}

export interface TagUpdate {
  packageName: string;
  tag: string;
  /** Null deletes the tag. The target version must be AVAILABLE (INV-3). */
  version: string | null;
  now: Date;
}

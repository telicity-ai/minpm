import { ReservationLostError, VersionConflictError } from "@minpm/storage-ports";
import { conflict, RegistryError } from "../domain/errors.ts";
import { STAGING_LEASE_MS } from "../domain/limits.ts";
import type { PackageName } from "../domain/package-name.ts";
import { blobKeyForIntegrity, validatePublishPayload } from "../domain/publish-payload.ts";
import type { RegistryDeps } from "./deps.ts";

export interface PublishInput {
  /** Name taken from the URL path and validated with the new-package rules */
  pkg: PackageName;
  /** PUT body sent by `npm publish` (manifest + base64 `_attachments`) (§4.3). The route checks size and nesting limits before parsing. */
  body: unknown;
}

export interface PublishResult {
  packageName: string;
  version: string;
  distTags: string[];
}

/**
 * Publish state machine (§5.1). Errors are thrown as RegistryError.
 *
 * 1. Authorize — the caller (routing gate) already checked publish permission and scope.
 * 2. Validate  — `validatePublishPayload()`: 400/413. Finishes before anything is written to storage.
 * 3. Reserve   — metadata.reserveVersion: VersionConflictError → 409 (INV-1). The lease is `STAGING_LEASE_MS`.
 *                Other errors are rethrown (the route turns them into 5xx).
 * 4. Store     — blobs.putIfAbsent(`blobKeyForIntegrity()`): on `exists`, check that head integrity and size match, otherwise 500.
 *                On failure, leave STAGING in place and throw (re-reserve after the lease expires, or reconcile).
 * 5. Commit    — metadata.commitVersion(distTags): ReservationLostError → 409. The usecase does not retry.
 * 6. Respond   — success is returned only after the commit.
 *
 * A dist.tarball the client put in the manifest is not stored. The tarball URL is built with `tarballUrl()` on every read (§3.1).
 * A new package's visibility is `private` (ADR-03).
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
  // The key is a SHA-512, so an object under the same key must have the same contents. A mismatch means the store is corrupt.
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

import type { ByteRange } from "@minpm/storage-ports";
import { RegistryError } from "../domain/errors.ts";
import type { PackageName } from "../domain/package-name.ts";
import {
  type AbbreviatedPackument,
  buildAbbreviatedPackument,
  buildPackument,
  buildVersionManifest,
  type Packument,
  type VersionManifestDoc,
} from "../domain/packument.ts";
import type { RegistryDeps } from "./deps.ts";

export type PackumentFormat = "full" | "abbreviated";

/** `Accept: application/vnd.npm.install-v1+json` returns the abbreviated packument used for install (§4.2). */
export const ABBREVIATED_PACKUMENT_MEDIA_TYPE = "application/vnd.npm.install-v1+json";

export interface PackumentRequest {
  pkg: PackageName;
  format: PackumentFormat;
  /** Registry address set by the operator. dist.tarball is built relative to this address (§3.1). */
  registryUrl: URL;
}

export interface PackumentResult {
  document: Packument | AbbreviatedPackument;
  /** Weak ETag built from the metadata revision (updatedAt). The route handles `If-None-Match` (§4.2). */
  etag: string;
  lastModified: Date;
}

/**
 * Builds a packument (§4.2). Includes only AVAILABLE versions and fills
 * dist.integrity (SHA-512 SRI), dist.shasum (SHA-1), and dist.tarball (tarballUrl()). Null when missing (404).
 */
export async function getPackument(deps: RegistryDeps, request: PackumentRequest): Promise<PackumentResult | null> {
  const { pkg, format, registryUrl } = request;
  const metadata = await deps.metadata.resolvePackage(pkg.name);
  if (metadata === null) {
    return null;
  }
  return {
    document:
      format === "abbreviated"
        ? buildAbbreviatedPackument(registryUrl, pkg, metadata)
        : buildPackument(registryUrl, pkg, metadata),
    etag: packumentEtag(metadata.updatedAt, format, registryUrl),
    lastModified: metadata.updatedAt,
  };
}

/**
 * The same URL is a different representation (full or abbreviated) depending on Accept, and dist.tarball depends on REGISTRY_URL.
 * A different representation needs a different ETag, so the format and a hash of registryUrl are included with the revision (updatedAt).
 */
function packumentEtag(updatedAt: Date, format: PackumentFormat, registryUrl: URL): string {
  const marker = format === "abbreviated" ? "a" : "f";
  return `W/"${updatedAt.getTime()}-${marker}-${fnv1a32Hex(registryUrl.href)}"`;
}

/** FNV-1a 32-bit. A short hash computed synchronously; not for security. */
function fnv1a32Hex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** `/{name}/{version}`. Manifest of an AVAILABLE version (including dist). Null when missing (404). Dist-tag names are not resolved (M2). */
export async function getVersionManifest(
  deps: RegistryDeps,
  request: { pkg: PackageName; version: string; registryUrl: URL },
): Promise<VersionManifestDoc | null> {
  const record = await deps.metadata.resolveVersion(request.pkg.name, request.version);
  return record === null ? null : buildVersionManifest(request.registryUrl, request.pkg, record);
}

export interface TarballRequest {
  pkg: PackageName;
  version: string;
  range?: ByteRange;
}

export interface TarballResult {
  body: ReadableStream<Uint8Array>;
  sizeBytes: number;
  etag: string;
  /** SRI SHA-512. Does not have to be a response header, but can be used for verification. */
  integrity: string;
  /** Actual returned range when the request was a Range request */
  range?: { offset: number; length: number };
}

/**
 * Opens the tarball object (§4.1). blobs.get uses the blob.key from metadata.resolveVersion. Versions are not inferred from an R2 listing (§3.1).
 * Null when the version is not AVAILABLE (404). 500 when D1 has the row but R2 has no object (consistency error).
 */
export async function getTarball(deps: RegistryDeps, request: TarballRequest): Promise<TarballResult | null> {
  const { pkg, version, range } = request;
  const record = await deps.metadata.resolveVersion(pkg.name, version);
  if (record === null) {
    return null;
  }
  // Decide unsatisfiable from the size alone, before opening the blob.
  if (range !== undefined && !isSatisfiable(range, record.blob.sizeBytes)) {
    throw new RegistryError(416, "range not satisfiable");
  }
  const stored = await deps.blobs.get(record.blob.key, range);
  if (stored === null) {
    // Present in D1 but missing in R2: a consistency error. Not a RegistryError, so the routing layer turns it into 500 and logs it.
    throw new Error(`blob missing for ${pkg.name}@${version}: ${record.blob.key}`);
  }
  return {
    body: stored.body,
    sizeBytes: stored.sizeBytes,
    etag: stored.etag,
    integrity: record.blob.integrity,
    ...(stored.range ? { range: stored.range } : {}),
  };
}

function isSatisfiable(range: ByteRange, size: number): boolean {
  if (size <= 0) {
    return false;
  }
  if ("suffix" in range) {
    return range.suffix > 0;
  }
  if (range.offset >= size) {
    return false;
  }
  return range.length === undefined || range.length > 0;
}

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

/** `Accept: application/vnd.npm.install-v1+json`이면 설치용 축약 packument를 반환한다 (§4.2). */
export const ABBREVIATED_PACKUMENT_MEDIA_TYPE = "application/vnd.npm.install-v1+json";

export interface PackumentRequest {
  pkg: PackageName;
  format: PackumentFormat;
  /** 운영자가 정한 레지스트리 주소. dist.tarball을 이 주소 기준으로 만든다 (§3.1). */
  registryUrl: URL;
}

export interface PackumentResult {
  document: Packument | AbbreviatedPackument;
  /** 메타데이터 revision(updatedAt)에서 만든 약한 ETag. `If-None-Match` 처리는 라우트가 한다 (§4.2). */
  etag: string;
  lastModified: Date;
}

/**
 * packument를 만든다 (§4.2). AVAILABLE 버전만 포함하며
 * dist.integrity(SHA-512 SRI), dist.shasum(SHA-1), dist.tarball(tarballUrl())을 채운다. 없으면 null (404).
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
 * 같은 URL이 Accept에 따라 전체/축약으로 다른 표현을 내고, dist.tarball은 REGISTRY_URL에 따라 달라진다.
 * 표현이 달라지면 ETag도 달라야 하므로 revision(updatedAt)에 형식과 registryUrl 해시를 함께 넣는다.
 */
function packumentEtag(updatedAt: Date, format: PackumentFormat, registryUrl: URL): string {
  const marker = format === "abbreviated" ? "a" : "f";
  return `W/"${updatedAt.getTime()}-${marker}-${fnv1a32Hex(registryUrl.href)}"`;
}

/** FNV-1a 32bit. 동기로 계산되는 짧은 해시이며 보안 용도가 아니다. */
function fnv1a32Hex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/** `/{name}/{version}`. AVAILABLE 버전의 manifest(dist 포함). 없으면 null (404). dist-tag 이름 해석은 하지 않는다 (M2). */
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
  /** SRI SHA-512. 응답 헤더에 쓰지 않아도 되지만 검증에 쓸 수 있다. */
  integrity: string;
  /** Range 요청이었다면 실제 반환 범위 */
  range?: { offset: number; length: number };
}

/**
 * tarball 객체를 연다 (§4.1). metadata.resolveVersion의 blob.key로 blobs.get한다. R2 목록으로 버전을 추론하지 않는다 (§3.1).
 * 버전이 AVAILABLE이 아니면 null (404). D1에는 있는데 R2에 객체가 없으면 500 (정합성 오류).
 */
export async function getTarball(deps: RegistryDeps, request: TarballRequest): Promise<TarballResult | null> {
  const { pkg, version, range } = request;
  const record = await deps.metadata.resolveVersion(pkg.name, version);
  if (record === null) {
    return null;
  }
  // blob을 열기 전에 크기만으로 만족 불가를 판정한다.
  if (range !== undefined && !isSatisfiable(range, record.blob.sizeBytes)) {
    throw new RegistryError(416, "range not satisfiable");
  }
  const stored = await deps.blobs.get(record.blob.key, range);
  if (stored === null) {
    // D1에는 있는데 R2에 없다: 정합성 오류. RegistryError가 아니므로 라우팅 계층이 500으로 바꾸고 로그를 남긴다.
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

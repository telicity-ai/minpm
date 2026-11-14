import type { ByteRange } from "@minpm/storage-ports";
import { notImplemented } from "../domain/errors.ts";
import type { PackageName } from "../domain/package-name.ts";
import type { AbbreviatedPackument, Packument, VersionManifestDoc } from "../domain/packument.ts";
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
export async function getPackument(_deps: RegistryDeps, _request: PackumentRequest): Promise<PackumentResult | null> {
  throw notImplemented("packument");
}

/** `/{name}/{version}`. AVAILABLE 버전의 manifest(dist 포함). 없으면 null (404). */
export async function getVersionManifest(
  _deps: RegistryDeps,
  _request: { pkg: PackageName; version: string; registryUrl: URL },
): Promise<VersionManifestDoc | null> {
  throw notImplemented("version manifest");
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
export async function getTarball(_deps: RegistryDeps, _request: TarballRequest): Promise<TarballResult | null> {
  throw notImplemented("tarball download");
}

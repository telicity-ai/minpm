import { notImplemented } from "../domain/errors.ts";
import type { PackageName } from "../domain/package-name.ts";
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

/**
 * packument를 만든다 (§4.2). AVAILABLE 버전만 포함하며
 * dist.integrity(SHA-512 SRI), dist.shasum(SHA-1), dist.tarball(tarballUrl())을 채운다.
 */
export async function getPackument(
  _deps: RegistryDeps,
  _request: PackumentRequest,
): Promise<Record<string, unknown> | null> {
  throw notImplemented("packument");
}

export async function getVersionManifest(
  _deps: RegistryDeps,
  _request: PackumentRequest & { version: string },
): Promise<Record<string, unknown> | null> {
  throw notImplemented("version manifest");
}

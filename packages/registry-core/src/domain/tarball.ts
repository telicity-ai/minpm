import type { PackageName } from "./package-name.ts";
import { RESERVED_SEGMENT } from "./package-path.ts";

/** npm 표준 tarball 파일명: scope를 뺀 이름과 버전 (`ui-1.0.0.tgz`) */
export function tarballFilename(pkg: PackageName, version: string): string {
  return `${pkg.unscopedName}-${version}.tgz`;
}

/** 레지스트리 기준 tarball 경로: `@scope/name/-/name-<version>.tgz` (unscoped: `name/-/name-<version>.tgz`) */
export function tarballPath(pkg: PackageName, version: string): string {
  return `${pkg.name}/${RESERVED_SEGMENT}/${tarballFilename(pkg, version)}`;
}

/**
 * npm 표준 tarball URL. registry.npmjs.org와 같은 `<registry>/@scope/name/-/name-<version>.tgz` 형태다.
 *
 * registryBase는 운영자가 정한 레지스트리 주소(하위 경로 포함 가능)다.
 * dist.tarball은 저장하지 않고 조회할 때마다 이 함수로 만든다 (§3.1).
 */
export function tarballUrl(registryBase: URL, pkg: PackageName, version: string): string {
  const base = registryBase.href.endsWith("/") ? registryBase.href : `${registryBase.href}/`;
  return `${base}${tarballPath(pkg, version)}`;
}

/** tarball 파일명에서 버전 부분을 꺼낸다. 이 패키지의 파일명 형태가 아니면 null. 버전 형식 검사는 호출자가 한다. */
export function versionFromTarballFilename(pkg: PackageName, filename: string): string | null {
  const prefix = `${pkg.unscopedName}-`;
  const suffix = ".tgz";
  if (!filename.startsWith(prefix) || !filename.endsWith(suffix)) {
    return null;
  }
  const version = filename.slice(prefix.length, -suffix.length);
  return version === "" ? null : version;
}

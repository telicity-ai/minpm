import type { PackageName } from "./package-name.ts";
import { RESERVED_SEGMENT } from "./package-path.ts";

/** npm-standard tarball filename: unscoped name and version (`ui-1.0.0.tgz`) */
export function tarballFilename(pkg: PackageName, version: string): string {
  return `${pkg.unscopedName}-${version}.tgz`;
}

/** Registry-relative tarball path: `@scope/name/-/name-<version>.tgz` (unscoped: `name/-/name-<version>.tgz`) */
export function tarballPath(pkg: PackageName, version: string): string {
  return `${pkg.name}/${RESERVED_SEGMENT}/${tarballFilename(pkg, version)}`;
}

/**
 * npm-standard tarball URL. Same shape as registry.npmjs.org: `<registry>/@scope/name/-/name-<version>.tgz`.
 *
 * registryBase is the registry address set by the operator (it may include a subpath).
 * dist.tarball is not stored; it is built with this function on every read (§3.1).
 */
export function tarballUrl(registryBase: URL, pkg: PackageName, version: string): string {
  const base = registryBase.href.endsWith("/") ? registryBase.href : `${registryBase.href}/`;
  return `${base}${tarballPath(pkg, version)}`;
}

/** Extracts the version from a tarball filename. Returns null if it is not this package's filename shape. The caller checks the version format. */
export function versionFromTarballFilename(pkg: PackageName, filename: string): string | null {
  const prefix = `${pkg.unscopedName}-`;
  const suffix = ".tgz";
  if (!filename.startsWith(prefix) || !filename.endsWith(suffix)) {
    return null;
  }
  const version = filename.slice(prefix.length, -suffix.length);
  return version === "" ? null : version;
}

/** Official SemVer 2.0.0 regex (semver.org). Rejects a `v` prefix, whitespace, and leading zeros. */
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

/** Like npm, version strings are accepted only up to 256 characters. */
const MAX_VERSION_LENGTH = 256;

export function isValidSemVer(version: string): boolean {
  return version.length <= MAX_VERSION_LENGTH && SEMVER.test(version);
}

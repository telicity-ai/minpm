/** SemVer 2.0.0 공식 정규식(semver.org). `v` 접두사·공백·선행 0은 받지 않는다. */
const SEMVER =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

/** npm과 같이 버전 문자열은 256자까지만 받는다. */
const MAX_VERSION_LENGTH = 256;

export function isValidSemVer(version: string): boolean {
  return version.length <= MAX_VERSION_LENGTH && SEMVER.test(version);
}

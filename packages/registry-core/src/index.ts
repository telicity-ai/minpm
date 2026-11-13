/**
 * registry-core의 공개 API. 패키지 밖에서는 이 파일로만 import한다 (dependency-cruiser가 검사한다).
 *
 *   domain/    순수 규칙. 저장소·런타임을 모른다 (이름, 경로, tarball, 정책, 한도, 오류).
 *   usecases/  domain 규칙과 storage-ports를 조합해 한 가지 일을 끝내는 동작 (publish, resolve, tags).
 */

// domain
export { notImplemented, RegistryError } from "./domain/errors.ts";
export { MAX_TARBALL_BYTES, STAGING_LEASE_MS } from "./domain/limits.ts";
export { type PackageName, type PackageNameResult, parsePackageName } from "./domain/package-name.ts";
export { type PackagePathSplit, RESERVED_SEGMENT, splitPackagePath } from "./domain/package-path.ts";
export { hasPermission, isInScope, type Permission, type TokenScopes } from "./domain/policy.ts";
export { tarballFilename, tarballPath, tarballUrl, versionFromTarballFilename } from "./domain/tarball.ts";
// usecases
export type { RegistryDeps } from "./usecases/deps.ts";
export { type PublishInput, type PublishResult, publish } from "./usecases/publish.ts";
export {
  ABBREVIATED_PACKUMENT_MEDIA_TYPE,
  getPackument,
  getVersionManifest,
  type PackumentFormat,
  type PackumentRequest,
} from "./usecases/resolve.ts";
export { listDistTags, removeDistTag, setDistTag } from "./usecases/tags.ts";

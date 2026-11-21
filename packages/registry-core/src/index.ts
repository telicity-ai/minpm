/**
 * Public API of registry-core. Code outside this package imports only this file (dependency-cruiser checks that).
 *
 *   domain/    Pure rules. Knows nothing about storage or the runtime (names, paths, tarballs, tokens, policy, OIDC trust policy, limits, errors).
 *   usecases/  Operations that combine domain rules and storage-ports to finish one job (authenticate, login, oidc, publish, resolve, tags).
 */

export type { ByteRange } from "@minpm/storage-ports";
// domain
export {
  badRequest,
  conflict,
  forbidden,
  notFound,
  notImplemented,
  payloadTooLarge,
  RegistryError,
  unauthorized,
} from "./domain/errors.ts";
export {
  AUTH_CODE_TTL_MS,
  MAX_JSON_DEPTH,
  MAX_PUBLISH_BODY_BYTES,
  MAX_TARBALL_BYTES,
  MAX_TRUSTED_PUBLISHERS_PER_PACKAGE,
  OIDC_TOKEN_RETENTION_MS,
  OIDC_TOKEN_TTL_MS,
  STAGING_LEASE_MS,
  TOKEN_TTL_DAYS,
} from "./domain/limits.ts";
export {
  type AuthorizeRequest,
  type AuthorizeRequestResult,
  createLoginRequest,
  parseAuthorizeRequest,
  SELF_ISSUE_PERMISSION,
} from "./domain/login.ts";
export {
  type GitHubOidcClaims,
  type GitHubTrustPolicy,
  matchesTrustPolicy,
  parseGitHubTrustPolicy,
  type TrustPolicyInputResult,
  workflowFileOf,
} from "./domain/oidc.ts";
export { type PackageName, type PackageNameResult, parsePackageName } from "./domain/package-name.ts";
export { type PackagePathSplit, RESERVED_SEGMENT, splitPackagePath } from "./domain/package-path.ts";
export type { AbbreviatedPackument, Packument, VersionDist, VersionManifestDoc } from "./domain/packument.ts";
export {
  checkAccess,
  hasPermission,
  isInScope,
  type PackageGrants,
  type Permission,
  type Principal,
  type TokenScopes,
} from "./domain/policy.ts";
export { blobKeyForIntegrity, type ValidatedPublish, validatePublishPayload } from "./domain/publish-payload.ts";
export { tarballFilename, tarballPath, tarballUrl, versionFromTarballFilename } from "./domain/tarball.ts";
export {
  type GeneratedToken,
  generateToken,
  hashTokenSecret,
  type ParsedToken,
  parseBearerToken,
  parseToken,
  resolveTokenExpiry,
  TOKEN_PREFIX,
  timingSafeEqualHex,
} from "./domain/token.ts";
// usecases
export { type AuthResult, authenticate } from "./usecases/authenticate.ts";
export type { AuthDeps, RegistryDeps } from "./usecases/deps.ts";
export { type ExchangeResult, exchangeAuthCode, issueAuthCode } from "./usecases/login.ts";
export { exchangeOidcToken, type OidcExchangeResult } from "./usecases/oidc.ts";
export { type PublishInput, type PublishResult, publish } from "./usecases/publish.ts";
export {
  ABBREVIATED_PACKUMENT_MEDIA_TYPE,
  getPackument,
  getTarball,
  getVersionManifest,
  type PackumentFormat,
  type PackumentRequest,
  type PackumentResult,
  type TarballRequest,
  type TarballResult,
} from "./usecases/resolve.ts";
export { listDistTags, removeDistTag, setDistTag } from "./usecases/tags.ts";

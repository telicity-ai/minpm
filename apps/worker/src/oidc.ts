import type { GitHubOidcClaims } from "@minpm/registry-core";
import { createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from "jose";

/**
 * Verifies a GitHub Actions OIDC JWT (ADR-07 §3). npm CLI trusted publishing sends it as
 * `Authorization: Bearer <JWT>` to `/-/npm/v1/oidc/token/exchange/package/{name}`.
 *
 * - Signature: GitHub's JWKS, RS256 only
 * - `iss`: `https://token.actions.githubusercontent.com`, `aud`: `npm:<registry hostname>`, `exp` and `nbf`
 * - `jti`, `sub`, `repository`, `repository_owner`, `workflow_ref`, and `runner_environment` are required
 *
 * Provider settings are constants in this file, not values the operator changes. If the operator could set the JWKS URL, any key would be trusted.
 * Failure reasons are not distinguished in the response or logs. The JWT is not logged (ADR-06 §8).
 */
export type OidcVerifier = (request: Request, audience: string) => Promise<GitHubOidcClaims | null>;

export const GITHUB_ACTIONS_ISSUER = "https://token.actions.githubusercontent.com";
const GITHUB_ACTIONS_JWKS = `${GITHUB_ACTIONS_ISSUER}/.well-known/jwks`;

/** A JWT is a few KB. A larger header is rejected without verification. */
const MAX_JWT_LENGTH = 16 * 1024;
/** Max length of a claim value, so logged and stored values (subject, label) stay bounded. */
const MAX_CLAIM_LENGTH = 512;
const BEARER = /^Bearer[ \t]+(\S+)$/i;
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

let remoteKeys: JWTVerifyGetKey | undefined;

function githubKeys(): JWTVerifyGetKey {
  if (remoteKeys === undefined) {
    remoteKeys = createRemoteJWKSet(new URL(GITHUB_ACTIONS_JWKS));
  }
  return remoteKeys;
}

/** `npm:<hostname>` — the audience the npm CLI uses when requesting an OIDC JWT (ADR-07 §1). */
export function npmAudience(registryUrl: URL): string {
  return `npm:${registryUrl.hostname}`;
}

/** Pass `keys` only in tests that inject a local JWKS. Omitted, GitHub's remote JWKS is used (reused inside the isolate). */
export function createGitHubOidcVerifier(keys?: JWTVerifyGetKey): OidcVerifier {
  return async (request, audience) => {
    const match = BEARER.exec(request.headers.get("authorization") ?? "");
    const jwt = match?.[1];
    if (jwt === undefined || jwt.length > MAX_JWT_LENGTH) {
      return null;
    }
    try {
      const getKey = keys ?? githubKeys();
      const { payload } = await jwtVerify(jwt, getKey, {
        issuer: GITHUB_ACTIONS_ISSUER,
        audience,
        algorithms: ["RS256"],
        requiredClaims: ["exp", "jti", "sub"],
      });
      const claim = (name: string): string | null => {
        const value = payload[name];
        return typeof value === "string" &&
          value !== "" &&
          value.length <= MAX_CLAIM_LENGTH &&
          !CONTROL_CHARS.test(value)
          ? value
          : null;
      };
      const jti = claim("jti");
      const subject = claim("sub");
      const repository = claim("repository");
      const repositoryOwner = claim("repository_owner");
      const workflowRef = claim("workflow_ref");
      const runnerEnvironment = claim("runner_environment");
      if (
        jti === null ||
        subject === null ||
        repository === null ||
        repositoryOwner === null ||
        workflowRef === null ||
        runnerEnvironment === null ||
        typeof payload.exp !== "number"
      ) {
        return null;
      }
      // environment is absent when the job has none. If present but malformed, reject without comparing it to policy.
      const environment = payload.environment === undefined ? null : claim("environment");
      if (payload.environment !== undefined && environment === null) {
        return null;
      }
      return {
        issuer: GITHUB_ACTIONS_ISSUER,
        jti,
        subject,
        repository,
        repositoryOwner,
        workflowRef,
        environment,
        runnerEnvironment,
        expiresAt: new Date(payload.exp * 1000),
      };
    } catch {
      // Signature and claim errors, and JWKS fetch failures, are all rejected.
      return null;
    }
  };
}

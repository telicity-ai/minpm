import type { GitHubOidcClaims } from "@minpm/registry-core";
import { createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from "jose";

/**
 * GitHub Actions OIDC JWT를 검증한다 (ADR-07 §3). npm CLI의 trusted publishing이
 * `Authorization: Bearer <JWT>`로 `/-/npm/v1/oidc/token/exchange/package/{name}`에 보낸다.
 *
 * - 서명: GitHub의 JWKS, RS256만
 * - `iss`: `https://token.actions.githubusercontent.com`, `aud`: `npm:<레지스트리 hostname>`, `exp`·`nbf`
 * - `jti`, `sub`, `repository`, `repository_owner`, `workflow_ref`, `runner_environment`가 있어야 한다
 *
 * provider 설정은 운영자가 바꾸는 값이 아니라 이 파일의 상수다. 운영자가 JWKS 주소를 넣을 수 있으면 아무 키나 신뢰하게 된다.
 * 실패 이유는 응답과 로그로 구분하지 않는다. JWT는 로그에 남기지 않는다 (ADR-06 §8).
 */
export type OidcVerifier = (request: Request, audience: string) => Promise<GitHubOidcClaims | null>;

export const GITHUB_ACTIONS_ISSUER = "https://token.actions.githubusercontent.com";
const GITHUB_ACTIONS_JWKS = `${GITHUB_ACTIONS_ISSUER}/.well-known/jwks`;

/** JWT는 수 KB다. 이보다 큰 헤더는 검증하지 않고 거부한다. */
const MAX_JWT_LENGTH = 16 * 1024;
/** 클레임 값의 길이 상한. 로그와 저장 값(subject, label)이 커지지 않게 한다. */
const MAX_CLAIM_LENGTH = 512;
const BEARER = /^Bearer[ \t]+(\S+)$/i;
// biome-ignore lint/suspicious/noControlCharactersInRegex: 제어 문자를 거부하는 것이 목적이다.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

let remoteKeys: JWTVerifyGetKey | undefined;

function githubKeys(): JWTVerifyGetKey {
  if (remoteKeys === undefined) {
    remoteKeys = createRemoteJWKSet(new URL(GITHUB_ACTIONS_JWKS));
  }
  return remoteKeys;
}

/** `npm:<hostname>` — npm CLI가 OIDC JWT를 요청할 때 쓰는 audience (ADR-07 §1). */
export function npmAudience(registryUrl: URL): string {
  return `npm:${registryUrl.hostname}`;
}

/** `keys`는 테스트에서 로컬 JWKS를 넣을 때만 준다. 생략하면 GitHub의 원격 JWKS를 쓴다(isolate 안에서 재사용). */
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
      // environment는 job에 없으면 빠진다. 있는데 형식이 틀리면 정책과 비교하지 않고 거부한다.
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
      // 서명·클레임 오류, JWKS 조회 실패 모두 거부한다.
      return null;
    }
  };
}

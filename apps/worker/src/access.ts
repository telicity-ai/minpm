import { createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from "jose";
import type { AccessIdentity } from "./context.ts";

/**
 * Cloudflare Access JWT(`Cf-Access-Jwt-Assertion`)를 직접 검증한다 (ADR-06 §1).
 * 헤더가 있다는 것만으로 믿지 않는다. workers.dev·preview URL처럼 Access를 거치지 않는 주소로 들어온 요청도 여기서 막힌다.
 *
 * - 서명: 팀의 JWKS(`https://<team>/cdn-cgi/access/certs`), RS256만
 * - `iss`: `https://<team>`, `aud`: 애플리케이션 AUD 태그, `exp`·`nbf`
 * - `email`이 있어야 한다. 사람이 아닌 service token(이메일 없음)은 셀프 발급을 받지 못한다.
 *
 * 설정이 없거나 형식이 틀리면 모든 요청을 거부한다(fail-closed). JWT와 오류 내용은 로그에 남기지 않는다.
 */
export type AccessVerifier = (request: Request) => Promise<AccessIdentity | null>;

export interface AccessConfig {
  /** `<team>.cloudflareaccess.com` */
  teamDomain: string;
  /** Access 애플리케이션의 AUD 태그 */
  audience: string;
}

const TEAM_DOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/;
const AUDIENCE = /^[0-9a-f]{64}$/;
const MAX_EMAIL_LENGTH = 254;
// biome-ignore lint/suspicious/noControlCharactersInRegex: 제어 문자를 거부하는 것이 목적이다.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** isolate 안에서 팀별 JWKS를 재사용한다. jose가 키를 캐시하고 모르는 kid가 오면 다시 받는다. */
const remoteKeys = new Map<string, JWTVerifyGetKey>();

/** 설정 값이 쓸 수 있는 형태인지. 아니면 null. */
export function accessConfigOf(env: { ACCESS_TEAM_DOMAIN?: string; ACCESS_AUD?: string }): AccessConfig | null {
  const teamDomain = (env.ACCESS_TEAM_DOMAIN ?? "").trim().toLowerCase();
  const audience = (env.ACCESS_AUD ?? "").trim().toLowerCase();
  if (!TEAM_DOMAIN.test(teamDomain) || !AUDIENCE.test(audience)) {
    return null;
  }
  return { teamDomain, audience };
}

/** `keys`는 테스트에서 로컬 JWKS를 넣을 때만 준다. 생략하면 팀의 원격 JWKS를 쓴다. */
export function createAccessVerifier(config: AccessConfig | null, keys?: JWTVerifyGetKey): AccessVerifier {
  if (config === null) {
    return async () => null;
  }
  const issuer = `https://${config.teamDomain}`;
  const getKey = keys ?? remoteKeysFor(issuer);
  return async (request) => {
    const assertion = request.headers.get("cf-access-jwt-assertion");
    if (assertion === null || assertion === "") {
      return null;
    }
    try {
      const { payload } = await jwtVerify(assertion, getKey, {
        issuer,
        audience: config.audience,
        algorithms: ["RS256"],
        requiredClaims: ["exp", "email"],
      });
      const email = payload.email;
      if (typeof email !== "string" || email === "" || email.length > MAX_EMAIL_LENGTH || CONTROL_CHARS.test(email)) {
        return null;
      }
      return { email };
    } catch {
      // 서명·클레임 오류, JWKS 조회 실패 모두 거부한다. 원인은 응답과 로그로 구분하지 않는다.
      return null;
    }
  };
}

function remoteKeysFor(issuer: string): JWTVerifyGetKey {
  let keys = remoteKeys.get(issuer);
  if (keys === undefined) {
    keys = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
    remoteKeys.set(issuer, keys);
  }
  return keys;
}

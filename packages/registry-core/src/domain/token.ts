import { notImplemented } from "./errors.ts";
import type { Permission } from "./policy.ts";

/**
 * 토큰 형식 `minpm_<id>_<secret>` (ADR-06 §2).
 *
 * - id: base32 소문자 16자. 공개 식별자이며 D1 `tokens.public_id`로 한 번에 찾는다 (§6.1의 prefix 조회).
 * - secret: base62 43자(약 256비트). `HMAC-SHA256(TOKEN_PEPPER, secret)`의 hex를 `token_hash`와 시간 일정 비교한다.
 * - 두 부분 모두 `_`가 없는 알파벳이라 `_`로 나누면 항상 세 조각이다.
 *
 * 해시 계산은 Web Crypto만 쓴다. Worker(검증)와 CLI(발급)가 같은 코드를 쓴다.
 * 형식이 맞지 않거나 id가 없거나 해시가 다르면 모두 같은 401이다 (어느 단계인지 구분하지 않는다).
 */
export const TOKEN_PREFIX = "minpm";

export interface ParsedToken {
  publicId: string;
  secret: string;
}

export interface GeneratedToken {
  /** 사용자에게 한 번만 보여 주는 원문. 저장·로그 금지. */
  token: string;
  publicId: string;
  tokenHash: string;
}

/** `minpm_<id>_<secret>` 파싱. 형식이 맞지 않으면 null. */
export function parseToken(_raw: string): ParsedToken | null {
  throw notImplemented("token parse");
}

/** `Authorization: Bearer <token>` 헤더에서 토큰을 꺼낸다. 헤더가 없거나 형식이 틀리면 null. */
export function parseBearerToken(_authorization: string | null): ParsedToken | null {
  throw notImplemented("bearer token parse");
}

/** `HMAC-SHA256(pepper, secret)`의 소문자 hex. */
export async function hashTokenSecret(_pepper: string, _secret: string): Promise<string> {
  throw notImplemented("token hash");
}

/** 길이가 다르면 false. 내용이 달라도 비교 시간이 일정하다. */
export function timingSafeEqualHex(_a: string, _b: string): boolean {
  throw notImplemented("timing-safe compare");
}

/** 새 토큰 원문·id·해시를 만든다 (CSPRNG 사용). 저장은 호출자의 몫이다. */
export async function generateToken(_pepper: string): Promise<GeneratedToken> {
  throw notImplemented("token generation");
}

/**
 * 만료 시각을 정한다 (ADR-06 §4). requestedDays를 주지 않으면 권한별 기본값을 쓰고, 최댓값을 넘거나 0 이하면 오류 값을 돌려준다.
 * 수명 상한은 `TOKEN_TTL_DAYS`다.
 */
export function resolveTokenExpiry(
  _permission: Permission,
  _requestedDays: number | undefined,
  _now: Date,
): { ok: true; expiresAt: Date } | { ok: false; reason: string } {
  throw notImplemented("token expiry");
}

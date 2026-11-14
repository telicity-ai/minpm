import { TOKEN_TTL_DAYS } from "./limits.ts";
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

const TOKEN_PATTERN = /^minpm_([a-z2-7]{16})_([0-9A-Za-z]{43})$/;
const BEARER_PATTERN = /^Bearer[ \t]+(\S+)$/i;

const BASE32_ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";
const BASE62_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const ID_BYTES = 10;
const SECRET_LENGTH = 43;
/** 256 이상의 바이트는 버려 `% 62`의 치우침을 없앤다 (62 * 4 = 248). */
const REJECTION_LIMIT = 248;
const MS_PER_DAY = 86_400_000;

/** `minpm_<id>_<secret>` 파싱. 형식이 맞지 않으면 null. */
export function parseToken(raw: string): ParsedToken | null {
  const match = TOKEN_PATTERN.exec(raw);
  if (match === null) {
    return null;
  }
  return { publicId: match[1] as string, secret: match[2] as string };
}

/** `Authorization: Bearer <token>` 헤더에서 토큰을 꺼낸다. 헤더가 없거나 형식이 틀리면 null. */
export function parseBearerToken(authorization: string | null): ParsedToken | null {
  if (authorization === null || authorization === "") {
    return null;
  }
  const match = BEARER_PATTERN.exec(authorization);
  if (match === null) {
    return null;
  }
  return parseToken(match[1] as string);
}

/** `HMAC-SHA256(pepper, secret)`의 소문자 hex. */
export async function hashTokenSecret(pepper: string, secret: string): Promise<string> {
  if (pepper === "") {
    throw new Error("TOKEN_PEPPER is empty");
  }
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(pepper), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(secret));
  let hex = "";
  for (const byte of new Uint8Array(signature)) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

/** 길이가 다르면 false. 내용이 달라도 비교 시간이 일정하다. */
export function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/** 바이트열을 패딩 없는 소문자 base32(RFC 4648)로 인코딩한다. */
function base32Encode(bytes: Uint8Array): string {
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += BASE32_ALPHABET[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) {
    out += BASE32_ALPHABET[(buffer << (5 - bits)) & 31];
  }
  return out;
}

/** rejection sampling으로 치우침 없는 base62 문자열을 만든다. */
function randomBase62(length: number): string {
  let out = "";
  while (out.length < length) {
    const bytes = crypto.getRandomValues(new Uint8Array(length * 2));
    for (const byte of bytes) {
      if (byte < REJECTION_LIMIT) {
        out += BASE62_ALPHABET[byte % 62];
        if (out.length === length) {
          break;
        }
      }
    }
  }
  return out;
}

/** 새 토큰 원문·id·해시를 만든다 (CSPRNG 사용). 저장은 호출자의 몫이다. */
export async function generateToken(pepper: string): Promise<GeneratedToken> {
  const publicId = base32Encode(crypto.getRandomValues(new Uint8Array(ID_BYTES)));
  const secret = randomBase62(SECRET_LENGTH);
  const tokenHash = await hashTokenSecret(pepper, secret);
  return { token: `${TOKEN_PREFIX}_${publicId}_${secret}`, publicId, tokenHash };
}

/**
 * 만료 시각을 정한다 (ADR-06 §4). requestedDays를 주지 않으면 권한별 기본값을 쓰고, 최댓값을 넘거나 0 이하면 오류 값을 돌려준다.
 * 수명 상한은 `TOKEN_TTL_DAYS`다.
 */
export function resolveTokenExpiry(
  permission: Permission,
  requestedDays: number | undefined,
  now: Date,
): { ok: true; expiresAt: Date } | { ok: false; reason: string } {
  const ttl = TOKEN_TTL_DAYS[permission];
  const days = requestedDays ?? ttl.default;
  if (!Number.isInteger(days) || days <= 0 || days > ttl.max) {
    return {
      ok: false,
      reason: `Token lifetime for ${permission} must be a whole number of days between 1 and ${ttl.max}.`,
    };
  }
  return { ok: true, expiresAt: new Date(now.getTime() + days * MS_PER_DAY) };
}

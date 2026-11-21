import { TOKEN_TTL_DAYS } from "./limits.ts";
import type { Permission } from "./policy.ts";

/**
 * Token format `minpm_<id>_<secret>` (ADR-06 §2).
 *
 * - id: 16 lowercase base32 characters. A public identifier, looked up in one step via D1 `tokens.public_id` (the prefix lookup in §6.1).
 * - secret: 43 base62 characters (about 256 bits). The hex of `HMAC-SHA256(TOKEN_PEPPER, secret)` is compared with `token_hash` in constant time.
 * - Neither part contains `_`, so splitting on `_` always yields three pieces.
 *
 * Hashing uses only Web Crypto. The Worker (verification) and the CLI (issuance) share this code.
 * A bad format, a missing id, and a hash mismatch are all the same 401 (the stage is not distinguished).
 */
export const TOKEN_PREFIX = "minpm";

export interface ParsedToken {
  publicId: string;
  secret: string;
}

export interface GeneratedToken {
  /** Plaintext shown to the user once. Do not store or log it. */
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
/** Bytes of 256 or more are discarded so `% 62` is unbiased (62 * 4 = 248). */
const REJECTION_LIMIT = 248;
const MS_PER_DAY = 86_400_000;

/** Parses `minpm_<id>_<secret>`. Returns null when the format does not match. */
export function parseToken(raw: string): ParsedToken | null {
  const match = TOKEN_PATTERN.exec(raw);
  if (match === null) {
    return null;
  }
  return { publicId: match[1] as string, secret: match[2] as string };
}

/** Extracts the token from an `Authorization: Bearer <token>` header. Returns null when the header is missing or malformed. */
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

/** Lowercase hex of `HMAC-SHA256(pepper, secret)`. */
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

/** False when the lengths differ. Comparison time stays constant even when the contents differ. */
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

/** Encodes bytes as unpadded lowercase base32 (RFC 4648). */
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

/** Builds an unbiased base62 string by rejection sampling. */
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

/** Builds a new token plaintext, id, and hash (uses a CSPRNG). Storage is the caller's job. */
export async function generateToken(pepper: string): Promise<GeneratedToken> {
  const publicId = base32Encode(crypto.getRandomValues(new Uint8Array(ID_BYTES)));
  const secret = randomBase62(SECRET_LENGTH);
  const tokenHash = await hashTokenSecret(pepper, secret);
  return { token: `${TOKEN_PREFIX}_${publicId}_${secret}`, publicId, tokenHash };
}

/**
 * Decides the expiry (ADR-06 §4). When requestedDays is omitted, the per-permission default is used; above the maximum or at or below 0, an error value is returned.
 * The lifetime ceiling is `TOKEN_TTL_DAYS`.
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

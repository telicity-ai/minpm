import type { Permission } from "./policy.ts";

/**
 * Rules for `minpm login` (loopback redirect + PKCE, RFC 8252 and RFC 7636) (ADR-06 §3, §5).
 * Owns authorize-request validation, PKCE computation, and one-time code generation and hashing. Uses only Web Crypto, so the Worker (verification) and the CLI (request) share this code.
 */

/** Permission of a self-issued token. Raising the ceiling is decided in a separate ADR (ADR-06 §5). */
export const SELF_ISSUE_PERMISSION: Permission = "read";

/** Authorize request that passed validation (query and form of `/-/web/authorize`). */
export interface AuthorizeRequest {
  /** `http://127.0.0.1:<port>/` as given. */
  redirectUri: string;
  /** base64url(SHA-256(code_verifier)) */
  codeChallenge: string;
  /** Value the CLI echoes back to check. The Worker only returns it unchanged. */
  state: string;
  /** Device name shown on the approval screen. Null when the format does not match (the request is not rejected). */
  client: string | null;
}

export type AuthorizeRequestResult = { ok: true; value: AuthorizeRequest } | { ok: false; reason: string };

const BASE64URL_43 = /^[A-Za-z0-9_-]{43}$/;
const STATE = /^[A-Za-z0-9_-]{16,128}$/;
const CODE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const CLIENT = /^[A-Za-z0-9._ -]{1,64}$/;
const REDIRECT_URI = /^http:\/\/127\.0\.0\.1:([0-9]{1,5})\/$/;

/**
 * Validates an authorize request. `redirect_uri` is accepted only as `http://127.0.0.1:<port>/`
 * (path `/`, no query, fragment, or userinfo, port 1–65535). `code_challenge_method` must be `S256`.
 * The failure reason is shown as-is on the approval screen, so it does not include the submitted values.
 */
export function parseAuthorizeRequest(get: (key: string) => string | null): AuthorizeRequestResult {
  const redirectUri = get("redirect_uri") ?? "";
  const port = Number(REDIRECT_URI.exec(redirectUri)?.[1] ?? Number.NaN);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return { ok: false, reason: "redirect_uri must be http://127.0.0.1:<port>/" };
  }
  if (get("code_challenge_method") !== "S256") {
    return { ok: false, reason: "code_challenge_method must be S256" };
  }
  const codeChallenge = get("code_challenge") ?? "";
  if (!BASE64URL_43.test(codeChallenge)) {
    return { ok: false, reason: "code_challenge must be 43 base64url characters" };
  }
  const state = get("state") ?? "";
  if (!STATE.test(state)) {
    return { ok: false, reason: "state must be 16 to 128 base64url characters" };
  }
  const client = get("client");
  return {
    ok: true,
    value: { redirectUri, codeChallenge, state, client: client !== null && CLIENT.test(client) ? client : null },
  };
}

/** code_verifier format from RFC 7636 §4.1. */
export function isValidCodeVerifier(value: string): boolean {
  return CODE_VERIFIER.test(value);
}

/** One-time code plaintext format (base64url of 32 bytes). */
export function isValidAuthCode(value: string): boolean {
  return BASE64URL_43.test(value);
}

/** `base64url(SHA-256(verifier))` (RFC 7636 §4.2 S256). */
export async function pkceChallenge(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await sha256(verifier)));
}

/** Builds a PKCE pair and state. The CLI uses this before the authorize request. */
export async function createLoginRequest(): Promise<{ codeVerifier: string; codeChallenge: string; state: string }> {
  const codeVerifier = randomBase64url(32);
  return { codeVerifier, codeChallenge: await pkceChallenge(codeVerifier), state: randomBase64url(24) };
}

/** Builds a one-time code plaintext and the hash stored for it. The plaintext is used only in the redirect; do not store or log it. */
export async function generateAuthCode(): Promise<{ code: string; codeHash: string }> {
  const code = randomBase64url(32);
  return { code, codeHash: await hashAuthCode(code) };
}

/** Lowercase hex SHA-256 of the code plaintext. The code is 256 bits of randomness, so it is hashed without a pepper. */
export async function hashAuthCode(code: string): Promise<string> {
  let hex = "";
  for (const byte of new Uint8Array(await sha256(code))) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

function sha256(text: string): Promise<ArrayBuffer> {
  return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
}

function randomBase64url(bytes: number): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

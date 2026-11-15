import type { Permission } from "./policy.ts";

/**
 * `minpm login`(loopback redirect + PKCE, RFC 8252·RFC 7636)의 규칙 (ADR-06 §3, §5).
 * 승인 요청 검증, PKCE 계산, 일회용 code 생성·해시를 맡는다. Web Crypto만 쓰므로 Worker(검증)와 CLI(요청)가 같은 코드를 쓴다.
 */

/** 셀프 발급 토큰의 권한. 상한을 올리는 규칙은 별도 ADR로 정한다 (ADR-06 §5). */
export const SELF_ISSUE_PERMISSION: Permission = "read";

/** 검증을 통과한 승인 요청 (`/-/web/authorize`의 쿼리·폼). */
export interface AuthorizeRequest {
  /** `http://127.0.0.1:<port>/` 그대로. */
  redirectUri: string;
  /** base64url(SHA-256(code_verifier)) */
  codeChallenge: string;
  /** CLI가 돌려받아 확인하는 값. Worker는 그대로 돌려줄 뿐이다. */
  state: string;
  /** 승인 화면에 보여 줄 기기 이름. 형식이 맞지 않으면 null(요청을 거부하지 않는다). */
  client: string | null;
}

export type AuthorizeRequestResult = { ok: true; value: AuthorizeRequest } | { ok: false; reason: string };

const BASE64URL_43 = /^[A-Za-z0-9_-]{43}$/;
const STATE = /^[A-Za-z0-9_-]{16,128}$/;
const CODE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const CLIENT = /^[A-Za-z0-9._ -]{1,64}$/;
const REDIRECT_URI = /^http:\/\/127\.0\.0\.1:([0-9]{1,5})\/$/;

/**
 * 승인 요청을 검증한다. `redirect_uri`는 `http://127.0.0.1:<port>/` 형태만 받는다
 * (경로 `/`, 쿼리·fragment·userinfo 없음, 포트 1~65535). `code_challenge_method`는 `S256`만 받는다.
 * 실패 이유는 승인 화면에 그대로 보여 주므로 값은 넣지 않는다.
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

/** RFC 7636 §4.1의 code_verifier 형식. */
export function isValidCodeVerifier(value: string): boolean {
  return CODE_VERIFIER.test(value);
}

/** 일회용 code 원문 형식(32바이트의 base64url). */
export function isValidAuthCode(value: string): boolean {
  return BASE64URL_43.test(value);
}

/** `base64url(SHA-256(verifier))` (RFC 7636 §4.2 S256). */
export async function pkceChallenge(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await sha256(verifier)));
}

/** PKCE 쌍과 state를 만든다. CLI가 승인 요청 전에 쓴다. */
export async function createLoginRequest(): Promise<{ codeVerifier: string; codeChallenge: string; state: string }> {
  const codeVerifier = randomBase64url(32);
  return { codeVerifier, codeChallenge: await pkceChallenge(codeVerifier), state: randomBase64url(24) };
}

/** 일회용 code 원문과 저장용 해시를 만든다. 원문은 리디렉션에만 쓰고 저장·로그 금지. */
export async function generateAuthCode(): Promise<{ code: string; codeHash: string }> {
  const code = randomBase64url(32);
  return { code, codeHash: await hashAuthCode(code) };
}

/** code 원문의 SHA-256 소문자 hex. code는 256비트 난수라 pepper 없이 해시한다. */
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

import { AUTH_CODE_TTL_MS } from "../domain/limits.ts";
import {
  type AuthorizeRequest,
  generateAuthCode,
  hashAuthCode,
  isValidAuthCode,
  isValidCodeVerifier,
  pkceChallenge,
  SELF_ISSUE_PERMISSION,
} from "../domain/login.ts";
import type { Permission } from "../domain/policy.ts";
import { generateToken, resolveTokenExpiry, timingSafeEqualHex } from "../domain/token.ts";
import type { AuthDeps } from "./deps.ts";

/**
 * 승인한 사람에게 일회용 code를 발급한다 (ADR-06 §3). AuthStore만 쓴다 (INV-4).
 * 호출자(`POST /-/web/authorize`)는 Access JWT 검증으로 `subject`를 얻은 뒤에만 부른다.
 * 돌려주는 code 원문은 `redirect_uri`로 보내는 데만 쓴다.
 */
export async function issueAuthCode(
  deps: AuthDeps,
  input: { subject: string; request: AuthorizeRequest },
): Promise<string> {
  const now = deps.now?.() ?? new Date();
  const { code, codeHash } = await generateAuthCode();
  await deps.tokens.saveAuthCode({
    codeHash,
    codeChallenge: input.request.codeChallenge,
    redirectUri: input.request.redirectUri,
    subject: input.subject,
    permission: SELF_ISSUE_PERMISSION,
    createdAt: now,
    expiresAt: new Date(now.getTime() + AUTH_CODE_TTL_MS),
  });
  return code;
}

export type ExchangeResult =
  | { ok: true; token: string; publicId: string; permission: Permission; expiresAt: Date; subject: string }
  /**
   * invalid_request: 형식이 틀렸다. invalid_grant: code가 없거나 썼거나 만료됐거나, redirect_uri·code_verifier가 맞지 않는다.
   * invalid_grant의 세부 이유는 구분하지 않는다.
   */
  | { ok: false; error: "invalid_request" | "invalid_grant" };

/**
 * 일회용 code를 토큰으로 바꾼다 (ADR-06 §3, `POST /-/auth/token`). AuthStore만 쓴다 (INV-4).
 *
 * code는 검증에 실패해도 꺼낸 시점에 지워진다. 그래서 code_verifier를 여러 번 시도할 수 없다.
 * 토큰은 `issued_via: "web"`, subject와 label은 승인한 사람의 이메일, 수명은 권한의 기본값이다.
 */
export async function exchangeAuthCode(
  deps: AuthDeps,
  input: { code: unknown; codeVerifier: unknown; redirectUri: unknown },
): Promise<ExchangeResult> {
  const { code, codeVerifier, redirectUri } = input;
  if (
    typeof code !== "string" ||
    typeof codeVerifier !== "string" ||
    typeof redirectUri !== "string" ||
    !isValidAuthCode(code) ||
    !isValidCodeVerifier(codeVerifier)
  ) {
    return { ok: false, error: "invalid_request" };
  }

  const now = deps.now?.() ?? new Date();
  const record = await deps.tokens.takeAuthCode(await hashAuthCode(code));
  if (record === null || record.expiresAt.getTime() <= now.getTime()) {
    return { ok: false, error: "invalid_grant" };
  }
  const challenge = await pkceChallenge(codeVerifier);
  if (record.redirectUri !== redirectUri || !timingSafeEqualHex(challenge, record.codeChallenge)) {
    return { ok: false, error: "invalid_grant" };
  }

  const expiry = resolveTokenExpiry(record.permission, undefined, now);
  if (!expiry.ok) {
    // 기본 수명은 항상 범위 안이다. 도달하면 정책 오류이므로 닫는다.
    throw new Error(expiry.reason);
  }
  const generated = await generateToken(deps.pepper);
  await deps.tokens.insertToken({
    publicId: generated.publicId,
    tokenHash: generated.tokenHash,
    label: record.subject,
    subject: record.subject,
    issuedVia: "web",
    permission: record.permission,
    packageScopes: null,
    createdAt: now,
    expiresAt: expiry.expiresAt,
    revokedAt: null,
  });
  return {
    ok: true,
    token: generated.token,
    publicId: generated.publicId,
    permission: record.permission,
    expiresAt: expiry.expiresAt,
    subject: record.subject,
  };
}

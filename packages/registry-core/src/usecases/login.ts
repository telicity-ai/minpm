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
 * Issues a one-time code to the person who approved (ADR-06 §3). Uses only AuthStore (INV-4).
 * The caller (`POST /-/web/authorize`) calls this only after it has a `subject` from Access JWT verification.
 * The returned code plaintext is used only to send to `redirect_uri`.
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
   * invalid_request: the format is wrong. invalid_grant: the code is missing, already used, or expired, or redirect_uri or code_verifier does not match.
   * The specific invalid_grant reason is not distinguished.
   */
  | { ok: false; error: "invalid_request" | "invalid_grant" };

/**
 * Exchanges a one-time code for a token (ADR-06 §3, `POST /-/auth/token`). Uses only AuthStore (INV-4).
 *
 * The code is deleted when it is taken, even if later checks fail. A code_verifier therefore cannot be retried.
 * The token is `issued_via: "web"`, subject and label are the approver's email, and the lifetime is the permission's default.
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
    // The default lifetime is always in range. Reaching this is a policy bug, so fail closed.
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
    grants: null,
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

import type { Principal } from "../domain/policy.ts";
import { hashTokenSecret, parseBearerToken, timingSafeEqualHex } from "../domain/token.ts";
import type { AuthDeps } from "./deps.ts";

export type AuthResult =
  | { ok: true; principal: Principal }
  /** Missing header, bad format, unknown id, hash mismatch, expiry, and revocation are not distinguished (ADR-06 §2). */
  | { ok: false };

/** Placeholder compared when the id is missing. It matches no real hash. */
const DUMMY_HASH = "0".repeat(64);

/**
 * Verifies a Bearer token (§6.1, INV-4). Reads only AuthStore.
 *
 * 1. `parseBearerToken(authorization)` — { ok: false } on failure
 * 2. `deps.tokens.findTokenByPublicId(publicId)` — { ok: false } when missing
 * 3. Compare `hashTokenSecret(pepper, secret)` with `tokenHash` via `timingSafeEqualHex`
 * 4. { ok: false } when `expiresAt <= now` or `revokedAt !== null`
 *
 * The hash is still computed when the id is missing, so response time does not reveal whether the id exists.
 * The caller (routing/define.ts) turns { ok: false } into 401.
 */
export async function authenticate(deps: AuthDeps, authorization: string | null): Promise<AuthResult> {
  const parsed = parseBearerToken(authorization);
  if (parsed === null) {
    return { ok: false };
  }

  const record = await deps.tokens.findTokenByPublicId(parsed.publicId);
  const computed = await hashTokenSecret(deps.pepper, parsed.secret);
  const hashMatches = timingSafeEqualHex(computed, record?.tokenHash ?? DUMMY_HASH);
  if (record === null || !hashMatches) {
    return { ok: false };
  }

  const now = deps.now?.() ?? new Date();
  if (record.expiresAt.getTime() <= now.getTime() || record.revokedAt !== null) {
    return { ok: false };
  }

  return {
    ok: true,
    principal: {
      tokenId: record.publicId,
      label: record.label,
      scopes: {
        permission: record.permission,
        ...(record.grants !== null ? { grants: record.grants } : {}),
      },
    },
  };
}

import { OIDC_TOKEN_TTL_MS } from "../domain/limits.ts";
import { GITHUB_HOSTED_RUNNER, type GitHubOidcClaims, matchesTrustPolicy } from "../domain/oidc.ts";
import type { PackageName } from "../domain/package-name.ts";
import { generateToken } from "../domain/token.ts";
import type { AuthDeps } from "./deps.ts";

export type OidcExchangeResult =
  | { ok: true; token: string; publicId: string; expiresAt: Date; policyId: number }
  /**
   * Not distinguished in the response (all the same 401, ADR-07 §1). `reason` is logged only, so an operator can fix the policy.
   * - runner: not a GitHub-hosted runner.
   * - policy: none of this package's trust policies match.
   * - replay: this JWT was already exchanged.
   */
  | { ok: false; reason: "runner" | "policy" | "replay" };

/**
 * Turns a signature-verified CI OIDC claim into a short `publish` token that can be used only for this one package (ADR-07 §4–§6).
 * Uses only AuthStore (the boundary of the INV-4 exception).
 *
 * Order is runner, then trust policy, then recording `jti`, then issuing the token. A JWT that fails the policy does not consume `jti`.
 * The token is `issued_via: "oidc"`, the subject is the OIDC `sub`, the label is `github:<owner/repo>`, and the lifetime is `OIDC_TOKEN_TTL_MS`.
 */
export async function exchangeOidcToken(
  deps: AuthDeps,
  input: { pkg: PackageName; claims: GitHubOidcClaims },
): Promise<OidcExchangeResult> {
  const { pkg, claims } = input;
  if (claims.runnerEnvironment !== GITHUB_HOSTED_RUNNER) {
    return { ok: false, reason: "runner" };
  }

  const policies = await deps.tokens.findTrustedPublishers(pkg.name);
  const policy = policies.find((p) => p.provider === "github" && matchesTrustPolicy(claims, p));
  if (policy === undefined) {
    return { ok: false, reason: "policy" };
  }

  const now = deps.now?.() ?? new Date();
  const fresh = await deps.tokens.useOidcJti({
    issuer: claims.issuer,
    jti: claims.jti,
    expiresAt: claims.expiresAt,
    usedAt: now,
  });
  if (!fresh) {
    return { ok: false, reason: "replay" };
  }

  const expiresAt = new Date(now.getTime() + OIDC_TOKEN_TTL_MS);
  const generated = await generateToken(deps.pepper);
  await deps.tokens.insertToken({
    publicId: generated.publicId,
    tokenHash: generated.tokenHash,
    label: `github:${claims.repository}`,
    subject: claims.subject,
    issuedVia: "oidc",
    permission: "publish",
    grants: { scopes: [], packages: [pkg.name] },
    createdAt: now,
    expiresAt,
    revokedAt: null,
  });
  return { ok: true, token: generated.token, publicId: generated.publicId, expiresAt, policyId: policy.id };
}

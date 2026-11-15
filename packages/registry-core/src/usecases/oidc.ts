import { OIDC_TOKEN_TTL_MS } from "../domain/limits.ts";
import { GITHUB_HOSTED_RUNNER, type GitHubOidcClaims, matchesTrustPolicy } from "../domain/oidc.ts";
import type { PackageName } from "../domain/package-name.ts";
import { generateToken } from "../domain/token.ts";
import type { AuthDeps } from "./deps.ts";

export type OidcExchangeResult =
  | { ok: true; token: string; publicId: string; expiresAt: Date; policyId: number }
  /**
   * 응답에서는 구분하지 않는다(모두 같은 401, ADR-07 §1). `reason`은 운영자가 정책을 고칠 수 있도록 로그에만 남긴다.
   * - runner: GitHub-hosted runner가 아니다.
   * - policy: 이 패키지의 신뢰 정책 중 맞는 것이 없다.
   * - replay: 이미 교환한 JWT다.
   */
  | { ok: false; reason: "runner" | "policy" | "replay" };

/**
 * 서명 검증을 통과한 CI OIDC 클레임을 이 패키지 하나에만 쓸 수 있는 짧은 `publish` 토큰으로 바꾼다 (ADR-07 §4~§6).
 * AuthStore만 쓴다 (INV-4 예외의 경계).
 *
 * 순서는 runner → 신뢰 정책 → `jti` 기록 → 토큰 발급이다. 정책에서 떨어진 JWT는 `jti`를 쓰지 않는다.
 * 토큰은 `issued_via: "oidc"`, subject는 OIDC `sub`, label은 `github:<owner/repo>`, 수명은 `OIDC_TOKEN_TTL_MS`다.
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

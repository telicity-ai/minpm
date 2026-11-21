import { describe, expect, it } from "vitest";
import { OIDC_TOKEN_TTL_MS } from "../../src/domain/limits.ts";
import type { GitHubOidcClaims } from "../../src/domain/oidc.ts";
import { checkAccess } from "../../src/domain/policy.ts";
import { authenticate } from "../../src/usecases/authenticate.ts";
import { exchangeOidcToken } from "../../src/usecases/oidc.ts";
import { createMemoryAuthDeps, pkgName } from "../support.ts";

const NOW = new Date("2026-06-01T00:00:00.000Z");

const claims = (overrides: Partial<GitHubOidcClaims> = {}): GitHubOidcClaims => ({
  issuer: "https://token.actions.githubusercontent.com",
  jti: crypto.randomUUID(),
  subject: "repo:acme/ui:environment:release",
  repository: "acme/ui",
  repositoryOwner: "acme",
  workflowRef: "acme/ui/.github/workflows/release.yml@refs/heads/main",
  environment: "release",
  runnerEnvironment: "github-hosted",
  expiresAt: new Date(NOW.getTime() + 5 * 60 * 1000),
  ...overrides,
});

function setup() {
  const deps = createMemoryAuthDeps();
  deps.now = () => NOW;
  const policy = deps.tokens.addTrustedPublisher({
    packageName: "@acme/ui",
    provider: "github",
    owner: "acme",
    repository: "ui",
    workflow: "release.yml",
    environment: null,
    createdAt: NOW,
  });
  return { deps, policy };
}

describe("exchangeOidcToken", () => {
  it("when the policy matches, issues a 15-minute publish token usable only for that one package", async () => {
    const { deps, policy } = setup();
    const result = await exchangeOidcToken(deps, { pkg: pkgName("@acme/ui"), claims: claims() });
    expect(result).toMatchObject({ ok: true, policyId: policy.id });
    if (!result.ok) return;
    expect(result.expiresAt.getTime() - NOW.getTime()).toBe(OIDC_TOKEN_TTL_MS);

    const stored = await deps.tokens.findTokenByPublicId(result.publicId);
    expect(stored).toMatchObject({
      label: "github:acme/ui",
      subject: "repo:acme/ui:environment:release",
      issuedVia: "oidc",
      permission: "publish",
      grants: { scopes: [], packages: ["@acme/ui"] },
      revokedAt: null,
    });

    const auth = await authenticate(deps, `Bearer ${result.token}`);
    expect(auth.ok).toBe(true);
    if (!auth.ok) return;
    expect(checkAccess(auth.principal, "publish", pkgName("@acme/ui"))).toBe("ok");
    expect(checkAccess(auth.principal, "publish", pkgName("@acme/other"))).toBe("forbidden");
    expect(checkAccess(auth.principal, "admin", null)).toBe("forbidden");
  });

  it("cannot exchange against another package's policy", async () => {
    const { deps } = setup();
    expect(await exchangeOidcToken(deps, { pkg: pkgName("@acme/other"), claims: claims() })).toEqual({
      ok: false,
      reason: "policy",
    });
  });

  it("a policy mismatch is policy and does not consume the jti", async () => {
    const { deps } = setup();
    const wrong = claims({ workflowRef: "acme/ui/.github/workflows/ci.yml@refs/heads/main" });
    expect(await exchangeOidcToken(deps, { pkg: pkgName("@acme/ui"), claims: wrong })).toEqual({
      ok: false,
      reason: "policy",
    });
    // An exchange of the same jti against a matching policy still works, so the earlier failure did not consume the jti.
    const ok = await exchangeOidcToken(deps, {
      pkg: pkgName("@acme/ui"),
      claims: { ...wrong, workflowRef: "acme/ui/.github/workflows/release.yml@refs/heads/main" },
    });
    expect(ok.ok).toBe(true);
  });

  it("a self-hosted runner is rejected before policies are consulted", async () => {
    const { deps } = setup();
    expect(
      await exchangeOidcToken(deps, { pkg: pkgName("@acme/ui"), claims: claims({ runnerEnvironment: "self-hosted" }) }),
    ).toEqual({ ok: false, reason: "runner" });
  });

  it("the same JWT (jti) cannot be exchanged twice", async () => {
    const { deps } = setup();
    const once = claims();
    expect((await exchangeOidcToken(deps, { pkg: pkgName("@acme/ui"), claims: once })).ok).toBe(true);
    expect(await exchangeOidcToken(deps, { pkg: pkgName("@acme/ui"), claims: once })).toEqual({
      ok: false,
      reason: "replay",
    });
  });

  it("exchanges when only one of several policies matches", async () => {
    const { deps } = setup();
    const second = deps.tokens.addTrustedPublisher({
      packageName: "@acme/ui",
      provider: "github",
      owner: "acme",
      repository: "ui-release",
      workflow: "publish.yml",
      environment: "prod",
      createdAt: NOW,
    });
    const result = await exchangeOidcToken(deps, {
      pkg: pkgName("@acme/ui"),
      claims: claims({
        repository: "acme/ui-release",
        workflowRef: "acme/ui-release/.github/workflows/publish.yml@refs/tags/v1",
        environment: "prod",
      }),
    });
    expect(result).toMatchObject({ ok: true, policyId: second.id });
  });
});

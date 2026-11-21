import { describe, expect, it } from "vitest";
import {
  type GitHubOidcClaims,
  matchesTrustPolicy,
  parseGitHubTrustPolicy,
  workflowFileOf,
} from "../../src/domain/oidc.ts";

const claims = (overrides: Partial<GitHubOidcClaims> = {}): GitHubOidcClaims => ({
  issuer: "https://token.actions.githubusercontent.com",
  jti: "jti-1",
  subject: "repo:acme/ui:environment:release",
  repository: "acme/ui",
  repositoryOwner: "acme",
  workflowRef: "acme/ui/.github/workflows/release.yml@refs/heads/main",
  environment: "release",
  runnerEnvironment: "github-hosted",
  expiresAt: new Date("2026-01-01T00:05:00.000Z"),
  ...overrides,
});

const policy = { owner: "acme", repository: "ui", workflow: "release.yml", environment: null };

describe("workflowFileOf", () => {
  it("extracts the caller workflow file name", () => {
    expect(workflowFileOf(claims())).toBe("release.yml");
    expect(workflowFileOf(claims({ workflowRef: "acme/ui/.github/workflows/publish.yaml@refs/tags/v1.0.0" }))).toBe(
      "publish.yaml",
    );
  });

  it.each([
    ["workflow in another repository", "acme/other/.github/workflows/release.yml@refs/heads/main"],
    ["repository name shares only a prefix", "acme/ui-kit/.github/workflows/release.yml@refs/heads/main"],
    ["subdirectory", "acme/ui/.github/workflows/nested/release.yml@refs/heads/main"],
    ["no ref", "acme/ui/.github/workflows/release.yml"],
    ["no file name", "acme/ui/.github/workflows/@refs/heads/main"],
    ["outside the workflows directory", "acme/ui/release.yml@refs/heads/main"],
  ])("%s is null", (_name, workflowRef) => {
    expect(workflowFileOf(claims({ workflowRef }))).toBeNull();
  });
});

describe("matchesTrustPolicy", () => {
  it("matches when owner, repository, and workflow are the same. An empty environment is not checked", () => {
    expect(matchesTrustPolicy(claims(), policy)).toBe(true);
    expect(matchesTrustPolicy(claims({ environment: null }), policy)).toBe(true);
  });

  it("when environment is set it must be equal", () => {
    const withEnv = { ...policy, environment: "release" };
    expect(matchesTrustPolicy(claims(), withEnv)).toBe(true);
    expect(matchesTrustPolicy(claims({ environment: "staging" }), withEnv)).toBe(false);
    expect(matchesTrustPolicy(claims({ environment: null }), withEnv)).toBe(false);
  });

  it.each([
    [
      "owner differs",
      claims({
        repositoryOwner: "evil",
        repository: "evil/ui",
        workflowRef: "evil/ui/.github/workflows/release.yml@refs/heads/main",
      }),
    ],
    [
      "repository differs",
      claims({ repository: "acme/other", workflowRef: "acme/other/.github/workflows/release.yml@refs/heads/main" }),
    ],
    ["workflow differs", claims({ workflowRef: "acme/ui/.github/workflows/ci.yml@refs/heads/main" })],
    [
      "case differs",
      claims({ repository: "acme/UI", workflowRef: "acme/UI/.github/workflows/release.yml@refs/heads/main" }),
    ],
    ["repository_owner and repository disagree", claims({ repositoryOwner: "other" })],
  ])("does not match when %s", (_name, value) => {
    expect(matchesTrustPolicy(value, policy)).toBe(false);
  });
});

describe("parseGitHubTrustPolicy", () => {
  it("splits owner/repository and does not rewrite the values", () => {
    expect(parseGitHubTrustPolicy({ repository: "Acme-Org/ui.js", workflow: "release.yml" })).toEqual({
      ok: true,
      value: { owner: "Acme-Org", repository: "ui.js", workflow: "release.yml", environment: null },
    });
    expect(
      parseGitHubTrustPolicy({ repository: "acme/ui", workflow: "publish.yaml", environment: "npm release" }),
    ).toEqual({
      ok: true,
      value: { owner: "acme", repository: "ui", workflow: "publish.yaml", environment: "npm release" },
    });
  });

  it.each([
    ["no owner", { repository: "ui", workflow: "release.yml" }],
    ["two slashes", { repository: "acme/ui/x", workflow: "release.yml" }],
    ["owner starts with -", { repository: "-acme/ui", workflow: "release.yml" }],
    ["owner contains _", { repository: "ac_me/ui", workflow: "release.yml" }],
    ["repository is ..", { repository: "acme/..", workflow: "release.yml" }],
    ["repository contains a space", { repository: "acme/my ui", workflow: "release.yml" }],
    ["workflow contains a path", { repository: "acme/ui", workflow: ".github/workflows/release.yml" }],
    ["workflow extension", { repository: "acme/ui", workflow: "release.json" }],
    ["empty environment", { repository: "acme/ui", workflow: "release.yml", environment: "" }],
    ["environment with surrounding spaces", { repository: "acme/ui", workflow: "release.yml", environment: " prod" }],
    ["environment with a control character", { repository: "acme/ui", workflow: "release.yml", environment: "pr\nod" }],
    ["long environment", { repository: "acme/ui", workflow: "release.yml", environment: "e".repeat(256) }],
  ])("%s is rejected", (_name, input) => {
    expect(parseGitHubTrustPolicy(input).ok).toBe(false);
  });
});

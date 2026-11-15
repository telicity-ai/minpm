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
  it("caller workflow의 파일 이름을 꺼낸다", () => {
    expect(workflowFileOf(claims())).toBe("release.yml");
    expect(workflowFileOf(claims({ workflowRef: "acme/ui/.github/workflows/publish.yaml@refs/tags/v1.0.0" }))).toBe(
      "publish.yaml",
    );
  });

  it.each([
    ["다른 저장소의 workflow", "acme/other/.github/workflows/release.yml@refs/heads/main"],
    ["저장소 이름이 접두사만 같은 경우", "acme/ui-kit/.github/workflows/release.yml@refs/heads/main"],
    ["하위 디렉터리", "acme/ui/.github/workflows/nested/release.yml@refs/heads/main"],
    ["ref 없음", "acme/ui/.github/workflows/release.yml"],
    ["파일 이름 없음", "acme/ui/.github/workflows/@refs/heads/main"],
    ["workflows 디렉터리 밖", "acme/ui/release.yml@refs/heads/main"],
  ])("%s는 null", (_name, workflowRef) => {
    expect(workflowFileOf(claims({ workflowRef }))).toBeNull();
  });
});

describe("matchesTrustPolicy", () => {
  it("owner, repository, workflow가 같으면 맞는다. environment를 비우면 검사하지 않는다", () => {
    expect(matchesTrustPolicy(claims(), policy)).toBe(true);
    expect(matchesTrustPolicy(claims({ environment: null }), policy)).toBe(true);
  });

  it("environment를 지정하면 같아야 한다", () => {
    const withEnv = { ...policy, environment: "release" };
    expect(matchesTrustPolicy(claims(), withEnv)).toBe(true);
    expect(matchesTrustPolicy(claims({ environment: "staging" }), withEnv)).toBe(false);
    expect(matchesTrustPolicy(claims({ environment: null }), withEnv)).toBe(false);
  });

  it.each([
    [
      "owner가 다름",
      claims({
        repositoryOwner: "evil",
        repository: "evil/ui",
        workflowRef: "evil/ui/.github/workflows/release.yml@refs/heads/main",
      }),
    ],
    [
      "저장소가 다름",
      claims({ repository: "acme/other", workflowRef: "acme/other/.github/workflows/release.yml@refs/heads/main" }),
    ],
    ["workflow가 다름", claims({ workflowRef: "acme/ui/.github/workflows/ci.yml@refs/heads/main" })],
    [
      "대소문자가 다름",
      claims({ repository: "acme/UI", workflowRef: "acme/UI/.github/workflows/release.yml@refs/heads/main" }),
    ],
    ["repository_owner와 repository가 어긋남", claims({ repositoryOwner: "other" })],
  ])("%s면 맞지 않는다", (_name, value) => {
    expect(matchesTrustPolicy(value, policy)).toBe(false);
  });
});

describe("parseGitHubTrustPolicy", () => {
  it("owner/repository를 나누고 값은 바꾸지 않는다", () => {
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
    ["owner 없음", { repository: "ui", workflow: "release.yml" }],
    ["슬래시가 둘", { repository: "acme/ui/x", workflow: "release.yml" }],
    ["owner가 -로 시작", { repository: "-acme/ui", workflow: "release.yml" }],
    ["owner에 _", { repository: "ac_me/ui", workflow: "release.yml" }],
    ["저장소가 ..", { repository: "acme/..", workflow: "release.yml" }],
    ["저장소에 공백", { repository: "acme/my ui", workflow: "release.yml" }],
    ["workflow에 경로", { repository: "acme/ui", workflow: ".github/workflows/release.yml" }],
    ["workflow 확장자", { repository: "acme/ui", workflow: "release.json" }],
    ["빈 environment", { repository: "acme/ui", workflow: "release.yml", environment: "" }],
    ["앞뒤 공백 environment", { repository: "acme/ui", workflow: "release.yml", environment: " prod" }],
    ["제어 문자 environment", { repository: "acme/ui", workflow: "release.yml", environment: "pr\nod" }],
    ["긴 environment", { repository: "acme/ui", workflow: "release.yml", environment: "e".repeat(256) }],
  ])("%s는 거부한다", (_name, input) => {
    expect(parseGitHubTrustPolicy(input).ok).toBe(false);
  });
});

/**
 * CI OIDC 교환의 신뢰 정책 규칙 (ADR-07 §3, §4). npmjs.com trusted publishing과 같은 모양이다.
 *
 * JWT 서명·`iss`·`aud`·`exp` 검증은 jose를 쓰는 `apps/worker`가 맡는다. 여기에는 검증을 통과한 클레임과
 * 정책을 비교하는 순수 규칙과, 운영자 CLI가 정책을 등록할 때 쓰는 입력 검증만 둔다.
 */

/** 서명 검증을 통과한 GitHub Actions OIDC 클레임 중 정책 비교에 쓰는 것. */
export interface GitHubOidcClaims {
  /** `iss`. `jti`와 함께 재사용 방지 키다. */
  issuer: string;
  jti: string;
  /** `sub` (예: `repo:acme/ui:environment:release`). 발급 토큰의 subject가 된다. */
  subject: string;
  /** `owner/repo` */
  repository: string;
  repositoryOwner: string;
  /** caller workflow: `owner/repo/.github/workflows/<file>@<ref>` */
  workflowRef: string;
  /** job에 environment가 없으면 null */
  environment: string | null;
  /** `github-hosted` 또는 `self-hosted` */
  runnerEnvironment: string;
  expiresAt: Date;
}

/** 정책 비교에 쓰는 필드. storage-ports의 `TrustedPublisherRecord`와 같은 모양이다. */
export interface GitHubTrustPolicy {
  owner: string;
  repository: string;
  workflow: string;
  environment: string | null;
}

/** npmjs.com과 같이 GitHub-hosted runner만 받는다 (ADR-07 §3). */
export const GITHUB_HOSTED_RUNNER = "github-hosted";

const WORKFLOWS_DIR = ".github/workflows/";

/**
 * `workflow_ref`에서 workflow 파일 이름을 꺼낸다. 형태가 다르거나 다른 저장소의 workflow를 가리키면 null.
 * caller workflow는 항상 클레임의 `repository` 안에 있다. `workflow_call`로 불린 reusable workflow는 `job_workflow_ref`라
 * 여기서 쓰지 않는다(npmjs.com과 같이 caller로 검사한다).
 */
export function workflowFileOf(claims: Pick<GitHubOidcClaims, "repository" | "workflowRef">): string | null {
  const prefix = `${claims.repository}/${WORKFLOWS_DIR}`;
  if (!claims.workflowRef.startsWith(prefix)) {
    return null;
  }
  const rest = claims.workflowRef.slice(prefix.length);
  const at = rest.indexOf("@");
  if (at <= 0) {
    return null;
  }
  const file = rest.slice(0, at);
  return file.includes("/") ? null : file;
}

/** 클레임이 정책에 맞는지. 모든 비교는 대소문자를 구분하는 정확 일치다. */
export function matchesTrustPolicy(claims: GitHubOidcClaims, policy: GitHubTrustPolicy): boolean {
  return (
    claims.repositoryOwner === policy.owner &&
    claims.repository === `${policy.owner}/${policy.repository}` &&
    workflowFileOf(claims) === policy.workflow &&
    (policy.environment === null || claims.environment === policy.environment)
  );
}

export type TrustPolicyInputResult = { ok: true; value: GitHubTrustPolicy } | { ok: false; reason: string };

/** GitHub의 user·organization 이름: 영숫자와 `-`, 39자 이하, `-`로 시작하거나 끝나지 않는다. */
const GITHUB_OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
/** GitHub 저장소 이름: 영숫자와 `.`, `_`, `-`, 100자 이하. `.`과 `..`은 쓸 수 없다. */
const GITHUB_REPOSITORY = /^[A-Za-z0-9._-]{1,100}$/;
/** workflow 파일 이름: 경로 없이 `.yml`·`.yaml`로 끝난다. */
const WORKFLOW_FILE = /^[A-Za-z0-9._-]+\.ya?ml$/;
const MAX_ENVIRONMENT_LENGTH = 255;
// biome-ignore lint/suspicious/noControlCharactersInRegex: 제어 문자를 거부하는 것이 목적이다.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * 운영자가 등록하려는 GitHub 신뢰 정책을 검증한다 (`minpm trust add`). 값은 바꾸지 않는다(대소문자 구분 정확 일치).
 * `repository`는 `owner/repo` 형태로 받는다.
 */
export function parseGitHubTrustPolicy(input: {
  repository: string;
  workflow: string;
  environment?: string | undefined;
}): TrustPolicyInputResult {
  const slash = input.repository.indexOf("/");
  const owner = slash < 0 ? "" : input.repository.slice(0, slash);
  const repository = slash < 0 ? "" : input.repository.slice(slash + 1);
  if (!GITHUB_OWNER.test(owner) || !GITHUB_REPOSITORY.test(repository) || repository === "." || repository === "..") {
    return { ok: false, reason: "repository must be <owner>/<repository> with GitHub name characters" };
  }
  if (!WORKFLOW_FILE.test(input.workflow)) {
    return { ok: false, reason: "workflow must be a file name ending in .yml or .yaml, without a path" };
  }
  let environment: string | null = null;
  if (input.environment !== undefined) {
    if (
      input.environment === "" ||
      input.environment.length > MAX_ENVIRONMENT_LENGTH ||
      input.environment.trim() !== input.environment ||
      CONTROL_CHARS.test(input.environment)
    ) {
      return {
        ok: false,
        reason: `environment must be 1-${MAX_ENVIRONMENT_LENGTH} characters without control characters or surrounding spaces`,
      };
    }
    environment = input.environment;
  }
  return { ok: true, value: { owner, repository, workflow: input.workflow, environment } };
}

/**
 * Trust-policy rules for a CI OIDC exchange (ADR-07 §3, §4). Same shape as npmjs.com trusted publishing.
 *
 * JWT signature, `iss`, `aud`, and `exp` checks belong to `apps/worker`, which uses jose. This module keeps only
 * the pure rules that compare a verified claim with a policy, and the input checks the operator CLI uses when registering a policy.
 */

/** GitHub Actions OIDC claims that passed signature verification and are used for policy comparison. */
export interface GitHubOidcClaims {
  /** `iss`. Together with `jti`, the replay-prevention key. */
  issuer: string;
  jti: string;
  /** `sub` (for example `repo:acme/ui:environment:release`). Becomes the issued token's subject. */
  subject: string;
  /** `owner/repo` */
  repository: string;
  repositoryOwner: string;
  /** caller workflow: `owner/repo/.github/workflows/<file>@<ref>` */
  workflowRef: string;
  /** Null when the job has no environment */
  environment: string | null;
  /** `github-hosted` or `self-hosted` */
  runnerEnvironment: string;
  expiresAt: Date;
}

/** Fields used for policy comparison. Same shape as `TrustedPublisherRecord` in storage-ports. */
export interface GitHubTrustPolicy {
  owner: string;
  repository: string;
  workflow: string;
  environment: string | null;
}

/** Like npmjs.com, only a GitHub-hosted runner is accepted (ADR-07 §3). */
export const GITHUB_HOSTED_RUNNER = "github-hosted";

const WORKFLOWS_DIR = ".github/workflows/";

/**
 * Extracts the workflow file name from `workflow_ref`. Returns null when the shape differs or it points at another repository's workflow.
 * The caller workflow is always inside the claim's `repository`. A reusable workflow invoked via `workflow_call` is `job_workflow_ref`,
 * so it is not used here (like npmjs.com, the caller is what is checked).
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

/** Whether the claims match the policy. Every comparison is a case-sensitive exact match. */
export function matchesTrustPolicy(claims: GitHubOidcClaims, policy: GitHubTrustPolicy): boolean {
  return (
    claims.repositoryOwner === policy.owner &&
    claims.repository === `${policy.owner}/${policy.repository}` &&
    workflowFileOf(claims) === policy.workflow &&
    (policy.environment === null || claims.environment === policy.environment)
  );
}

export type TrustPolicyInputResult = { ok: true; value: GitHubTrustPolicy } | { ok: false; reason: string };

/** GitHub user or organization name: alphanumerics and `-`, at most 39 characters, and not starting or ending with `-`. */
const GITHUB_OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
/** GitHub repository name: alphanumerics and `.`, `_`, `-`, at most 100 characters. `.` and `..` are not allowed. */
const GITHUB_REPOSITORY = /^[A-Za-z0-9._-]{1,100}$/;
/** Workflow file name: no path, and ends in `.yml` or `.yaml`. */
const WORKFLOW_FILE = /^[A-Za-z0-9._-]+\.ya?ml$/;
const MAX_ENVIRONMENT_LENGTH = 255;
// biome-ignore lint/suspicious/noControlCharactersInRegex: the point is to reject control characters.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * Validates a GitHub trust policy an operator wants to register (`minpm trust add`). Values are not rewritten (case-sensitive exact match).
 * `repository` is accepted as `owner/repo`.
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

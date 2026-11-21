# Security policy

minpm is a registry that handles private packages and auth tokens. Vulnerability reports are welcome.

## Supported versions

Before 1.0, only the latest minor version receives security fixes.

| Version | Supported |
| ------- | --------- |
| 0.1.x   | ✅        |

## Reporting a vulnerability

**Do not file it in a public issue, PR, or Discussion.**

Use GitHub's private vulnerability reporting. Open it from the repository's
[Security tab → Report a vulnerability](https://github.com/telicity-ai/minpm/security/advisories/new).

A report is faster to confirm when it includes the following.

- Affected package and version (`@minpm/worker`, `@minpm/cli`, and so on)
- Reproduction steps or a proof of concept
- Expected impact (for example: reading a tarball without auth, publishing to another scope)
- Deployment shape (host root / subpath, whether Cloudflare Access is in use)

Do not include real tokens, peppers, or internal package contents in the report. Replace them with fake values.

## Handling

- We acknowledge receipt within 3 business days.
- A confirmed vulnerability is fixed in a release and published as a GitHub Security Advisory.
- Please do not disclose the details before a fix is available. Reporters are credited in the advisory if they want to be.

## Scope

In scope

- Auth and authorization bypass: reading R2/D1 before authentication, exceeding a token's permission or scope limits
- Flaws in `minpm login` (Cloudflare Access JWT verification, PKCE, one-time code) and in the CI OIDC exchange (JWT verification, trust policy)
- Tokens, peppers, or Authorization headers leaked in logs or responses
- Private responses stored in a shared cache
- Path and package-name handling flaws: reading or overwriting another package's tarball, changing a published version
- Flaws in how `@minpm/cli` stores a token or edits `.npmrc`

Out of scope

- Problems caused by the operator's deploy configuration. Examples: leaving `workers_dev` enabled, opening an R2 bucket to the public, leaking the pepper.
  Required deploy settings are in the [deploy doc](docs/operations/deploy.md). If the doc is wrong or recommends a dangerous setting, that is in scope.
- Vulnerabilities in the Cloudflare platform itself (Workers, R2, D1, Access). Report those to Cloudflare.
- Dependency vulnerabilities that minpm does not actually reach
- The contents of a package an authenticated `publish` principal published to its own scope

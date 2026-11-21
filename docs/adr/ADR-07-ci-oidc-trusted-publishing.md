# ADR-07: CI OIDC exchange (npm trusted publishing)

- Status: accepted (implementation: [#20](https://github.com/telicity-ai/minpm/issues/20); operations doc: [Publishing from CI](../operations/ci-publishing.md))
- Related: [ADR-06](ADR-06-token-issuance.md) §1 (credentials), §4 (expiry), §6 (auth endpoints with no minpm token), §8 (logs), INV-4

## Context

For CI to publish today, the operator must create a long-lived token (maximum 90 days) with `minpm token create --permission publish` and store it in a CI secret.
ADR-06 decided to replace that by exchanging a CI OIDC JWT for a short-lived minpm token, and wrote the path as `/-/oidc/exchange`.

The npm CLI (11.5.1 and newer) already has this exchange (trusted publishing on npmjs.com). Client behavior, confirmed from npm 11.19.0's `lib/utils/oidc.js` and
`lib/commands/publish.js`, is as follows.

- `npm publish` always attempts the exchange before the actual publish. It runs only on GitHub Actions, GitLab CI, and CircleCI.
- On GitHub Actions it obtains an OIDC JWT from `ACTIONS_ID_TOKEN_REQUEST_URL` (`permissions: id-token: write` is required).
  `audience` is `npm:<registry hostname>`. GitLab and CircleCI pass the JWT in the `NPM_ID_TOKEN` environment variable.
- The exchange request is `POST /-/npm/v1/oidc/token/exchange/package/<escapedName>`, with the JWT in `Authorization: Bearer`. There is no body.
- It sets `token` from the response body as that registry's `_authToken`, then publishes.
- If the exchange fails, it falls through with no error and tries to publish with the existing credentials. The failure reason is visible only as the response `message`, at `--loglevel verbose`.
- Because it builds the exchange URL with `new URL('/-/npm/...', registry)`, the registry address's subpath is dropped.
  `https://example.com/npm/` is sent to `https://example.com/-/npm/v1/oidc/token/exchange/package/...`.

npmjs.com rules ([trusted publishers](https://docs.npmjs.com/trusted-publishers)):

- A trusted publisher is configured per package (at most 10 per package).
- GitHub Actions requires organization or user, repository, and workflow file name. environment is optional. Every value must match exactly, case-sensitive.
- Only GitHub-hosted runners are supported. Self-hosted runners are not.
- A workflow invoked via `workflow_call` is checked against the caller workflow's name.
- The exchanged credential is short-lived, usable only for that workflow and package, and cannot be reused.
- Trusted publishing is not used to install private dependencies (`npm install`). The docs say to use a read-only token for install.

We have not confirmed whether pnpm, Yarn, or Bun perform the same exchange. npm's docs cover only the npm CLI, and the local Bun 1.4.3 binary has no exchange path.

That the real npm CLI (11.19.0) calls minpm's exchange path in the `@scope%2fname` form, and reads `message` from a 401 response,
was confirmed by e2e (`tests/e2e`, `wrangler dev`). The success path needs GitHub's signing keys, so it is covered by worker tests (a local JWKS).

## Decision

Follow npmjs.com trusted publishing as-is. This applies the CLAUDE.md rule "follow the npm registry standard. Do not invent local rules."

### 1. One endpoint, the npm standard path

```
POST /-/npm/v1/oidc/token/exchange/package/{name}
Authorization: Bearer <CI OIDC JWT>

200 { "token": "minpm_<id>_<secret>" }
```

- Do not build ADR-06's `/-/oidc/exchange`. Do not build an exchange script or a composite action either.
  CI only needs `permissions: id-token: write`, npm 11.5.1 or newer (Node 22.14.0 or newer), and the registry setting in `.npmrc`.
- `{name}` accepts both `@scope%2fname` and `@scope/name`, like the other routes. It is the publish target, so it is validated with the new-package name rules.
- The response is `Cache-Control: no-store`.
- Every failure response is the same 401, and the body carries `message`, which npm reads. The response does not distinguish a bad signature, `aud`, expiry, policy mismatch, or reuse.
- The docs say a project that uses pnpm, Yarn, or Bun still uses `npm publish` for the CI publish step.

### 2. Supported only on a host-root deploy

npm drops the subpath from the exchange URL, so a deploy whose `REGISTRY_URL` has a subpath cannot use this exchange.
Do not add a separate endpoint for those deploys. That would be a local rule, and the script that calls it would have to be maintained separately.
A subpath deploy keeps using an operator-issued `publish` token. State this constraint in the deploy doc.

npm still sends the exchange request on a subpath deploy. So `npm publish` in a job that has `id-token: write` (common because of provenance)
sends the OIDC JWT as a Bearer token to another service that answers at the host root. That service receives a JWT that is valid for a few minutes and whose
`aud` is `npm:<hostname>`. Any party that accepts this `aud` can attempt an exchange with that JWT.
Document this risk in the deploy doc as well, and tell publish jobs on a subpath deploy not to set `id-token: write`.

### 3. JWT verification

Provider settings (issuer, JWKS URL, claim mapping) are a constant table in code, not settings an operator can change.
If an operator could supply a JWKS URL, they could trust any key. The first supported provider is GitHub Actions only.

| Item      | GitHub Actions                                                 |
| --------- | -------------------------------------------------------------- |
| `iss`     | `https://token.actions.githubusercontent.com`                  |
| JWKS      | `https://token.actions.githubusercontent.com/.well-known/jwks` |
| Algorithm | `RS256` only                                                   |
| `aud`     | Must equal `npm:<hostname of ctx.registryUrl>` exactly         |
| runner    | `runner_environment` must be `github-hosted`                   |

- Signature, `iss`, `aud`, `exp`, and `nbf` are checked with jose (`jwtVerify`). The JWKS is reused inside the isolate, the same way Access verification does (`apps/worker/src/access.ts`).
- Reject the JWT if `jti`, `sub`, `repository`, `repository_owner`, or `workflow_ref` is missing.
- A GitHub Enterprise custom issuer and self-hosted runners are not supported (same as npmjs.com).
- The npm client already supports GitLab and CircleCI, so they are supported later by adding an issuer and a claim mapping to this table.

### 4. Trust policy is per package

Stored in D1 in the same shape as an npmjs.com trusted publisher (migration 0004).

| Field       | Compared with the GitHub claim                                                           |
| ----------- | ---------------------------------------------------------------------------------------- |
| package     | Must equal the package name in the request path                                          |
| owner       | Must equal `repository_owner`                                                            |
| repository  | `repository` must equal `<owner>/<repository>`                                           |
| workflow    | Must equal the file name in `workflow_ref` (`owner/repo/.github/workflows/<file>@<ref>`) |
| environment | If set, must equal the `environment` claim. If empty, it is not checked                  |

- Every comparison is an exact match, case-sensitive. There are no wildcards and no scope-level policies.
- At most 10 policies per package. If any one matches, exchange. Whichever policy matches, the result is the same (a `publish` token for that package).
- `workflow` is the caller workflow's file name. `workflow_ref` points at the caller, so this matches npmjs.com's `workflow_call` behavior.
- Unlike npmjs.com, a policy can be registered before the package exists. npmjs.com's restriction exists to prove ownership.
  In minpm the operator owns every package, so the first publish can use OIDC.
- Policy lookup is auth state. It does not read package data (packages, versions, dist_tags) (ADR-06 §6).

### 5. An exchanged token can be used only for that one package

| Field         | Value                                                       |
| ------------- | ----------------------------------------------------------- |
| Permission    | `publish`                                                   |
| Package limit | The one requested package                                   |
| Lifetime      | Fixed at 15 minutes (`OIDC_TOKEN_TTL_MS`)                   |
| `subject`     | OIDC `sub` (for example `repo:acme/ui:environment:release`) |
| `label`       | `github:<repository>` (`username` from `/-/whoami`)         |
| `issued_via`  | `oidc`                                                      |

- Token limits today are scope-only (`packageScopes`), so a policy for `@acme/ui` would issue a token that can publish to all of `@acme/*`.
  So add a per-package allow-list to the token, and make `checkAccess` decide scope allow and package allow as one list.
- The client does not request a lifetime, so ADR-06 §4's "default 15 minutes, maximum 1 hour" becomes a fixed 15 minutes.
- Deleting a policy does not remove a token already issued (at most 15 minutes). To cut it off immediately, use `minpm token revoke --subject <sub>`.

#### Token permissions live in columns, not JSON

Today `tokens.scopes_json` is `{"permission": ..., "packageScopes": [...]}`, and a missing `packageScopes` means no limit.
Adding the package list as another key in this JSON causes the following problems.

- **fail-open.** `parseScopes` (`metadata-d1/src/d1-auth-store.ts`) ignores unknown keys.
  A previous Worker version that was rolled back, or that is still deploying, reads `{"permission":"publish","packages":["@acme/ui"]}` as a token that can publish to every package.
- **No DB constraint.** Two writers insert into `tokens`: the Worker (`insertToken`) and the CLI (SQL that `token-sql.ts` runs through `wrangler d1 execute`).
  The check both paths rely on is a DB CHECK, and `permission` inside JSON has none. The same kind of auth state, `issued_via` and `auth_codes.permission`, are columns with a CHECK.
- **Cannot be queried in SQL.** Queries such as "list publish tokens" and "revoke tokens that can publish to `@acme/ui`" cannot be done in SQL.

So migration 0004 recreates `tokens` and moves permissions to columns and a child table.

```sql
CREATE TABLE tokens (
  -- ... existing columns (except scopes_json)
  permission TEXT NOT NULL CHECK (permission IN ('read', 'publish', 'admin')),
  -- 'all' = no package limit, 'listed' = allow only rows in token_grants (if there are no rows, allow nothing)
  package_access TEXT NOT NULL CHECK (package_access IN ('all', 'listed')),
  -- ...
);

CREATE TABLE token_grants (
  token_id INTEGER NOT NULL REFERENCES tokens (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('scope', 'package')),
  -- scope is `@acme`, package is `@acme/ui`
  value TEXT NOT NULL,
  PRIMARY KEY (token_id, kind, value)
);

CREATE INDEX token_grants_value ON token_grants (kind, value);
```

- **"No limit" is an explicit value.** If "no grant rows means no limit", a missing or failed grant INSERT is fail-open again.
  So `package_access = 'listed'` with no rows allows nothing (the same meaning as today's `packageScopes: []`).
- **The token and its grants are written in an order that cannot widen access.** The Worker writes them in one D1 `batch` (a transaction).
  The CLI (`wrangler d1 execute --command`) does not assume a transaction. It inserts the `'listed'` token first and the grants in the next statement,
  so if the second statement fails the token only allows less. An unlimited token (`'all'`) is one statement.
- **An auth lookup is one D1 round trip.** When looking up a token by `public_id`, grants are read in the same query with a JOIN or a subquery.
- **Existing rows are converted and moved.** `permission` is copied as-is. If `packageScopes` is absent, move to `all`. If present, move to `listed` plus `scope` grants.
  A corrupt `scopes_json` row that the current code also cannot use is moved to `read`, `listed`, no grants, and revoked. It allows nothing. Only the record remains.
- **`scopes_json` is dropped.** A previous Worker fails when it SELECTs this column, so it is fail-closed.
  Under the upgrade order ("migration first, deploy second"), auth requests return 500 from when the migration is applied until the Worker is deployed. State that in the upgrade doc.
- Recreating the table is a destructive migration, so mark it backup-required, per the upgrade doc's rule.
- The port (`TokenRecord`) and the domain (`TokenScopes`) change to `permission` and `grants` (scope and package lists, or no limit).
  Update `d1-auth-store`, `token-sql`, the CLI `token create/list`, and `authStoreContract` together.

### 6. The same JWT is exchanged only once

- Record `(iss, jti)` in D1 until the JWT's `exp` (migration 0004). If it already exists, 401.
- As with `auth_codes`, delete expired rows in the same write.
- The order is JWT verification → policy match → record `jti` → issue the token. A JWT rejected at verification or at policy does not consume a `jti`.

### 7. INV-4 and routing

- Add an `auth: "oidc"` kind to the auth endpoints in ADR-06 §6. Just as `access` verifies the Access JWT in the gate,
  the gate checks the request limit (`AUTH_RATE_LIMIT`) → the package name (new-package rules, 400) → the OIDC JWT (401), and only then calls the handler.
  So auth state (trust policy, `jti`) is not read before the signature is verified.
- The handler receives `OidcContext` (`FlowContext` plus the verified package name and claims). It has no package-data ports and no `env` (the boundary of the INV-4 exception).
- An exchange request that arrives at the host root when `REGISTRY_URL` has a subpath is outside the registry, so it is 404.
- Make `toRoutingPath()` join the name after `/-/npm/v1/oidc/token/exchange/package/` into one segment.
  Update the oracle in `test/routing.differential.test.ts` (`test/support/legacy-router.ts`) as well.
- Add policy lookup and `jti` recording to `AuthStore`. Grow `authStoreContract` with them.

### 8. Operator CLI

Like `minpm token`, it writes straight to D1 with `wrangler d1 execute`.

```
minpm trust add <package> --github <owner>/<repository> --workflow <file.yml> [--environment <name>]
minpm trust list [<package>]
minpm trust remove <id>
```

- The package name is validated with the new-package rules of `parsePackageName()`.
- `--workflow` accepts only a file name ending in `.yml` or `.yaml` (no path).

### 9. Logs and cleanup

- Do not log an OIDC JWT or an issued token (ADR-06 §8).
- If a JWT that passed signature verification fails the policy, log the failure stage and the `repository`, `workflow_ref`, and `environment` claims so the operator can fix the policy.
  A signed claim is not a secret. Before signature verification, log only the fact of failure.
- One row is added to `tokens` per publish. `scheduled` deletes `oidc` token rows 30 days after expiry (initial value).

## Not decided

- **Installing private dependencies from CI.** The npm approach covers publish only. For now, store a read token as a CI secret (same guidance as npmjs.com).
  Receiving a read token via OIDC needs an endpoint and an exchange script that are not in the npm standard, so decide that separately.
- **When to support GitLab and CircleCI.** Support them by adding to the table in §3.
- **Pinning `repository_id` and `repository_owner_id`.** This stops the attack of deleting or renaming a repository and registering the same name again.
  It is not an npmjs.com setting. Risk is low for an organization-owned private repository, so decide it later as a hardening item.
- **dist-tag changes.** npm 11.21.0 and newer can also change dist-tags through trusted publishing. Check whether that calls the same exchange endpoint.
  If it does, it works as-is, because the exchanged token has `publish`.
- **The rate-limit key.** GitHub-hosted runners share IP ranges across many organizations. Check whether a per-IP limit blocks legitimate CI, and change the key if needed.
  Known case: with the example config (10 per minute), if one job publishes more than 10 packages, the 11th onward is 429. For now the operations doc tells operators to raise the limit.

## Consequences

- A minpm deployed at the host root no longer needs a publish secret stored in CI. The CI setup matches npmjs.com trusted publishing.
- We do not maintain an endpoint or a script that is outside the npm standard.
- A subpath deploy, and CI that publishes with a package manager other than npm, cannot use this exchange. The former keeps a long-lived `publish` token. The latter changes only the publish step to `npm publish`.
- The token model gains a per-package limit. Token permissions move from JSON to columns with a CHECK and to `token_grants`, so an unknown field cannot widen permissions.
- D1 migration 0004 recreates `tokens` and creates `token_grants`, the trust-policy table, and the `jti` table. `SCHEMA_VERSION` is 4. It is a destructive migration.

## Implementation order

1. ~~Token permission storage change: recreate `tokens` and add `token_grants` in migration 0004, plus `TokenRecord`, `TokenScopes`, `checkAccess`, `token-sql` and the CLI, and the contract tests~~
2. ~~Trust-policy and `jti` tables in migration 0004, `AuthStore` policy lookup and `jti` recording, and the contract tests~~
3. ~~Routing (`toRoutingPath`, the `auth: "oidc"` route) and the differential test~~
4. ~~JWT verification and the exchange handler. With JWTs signed by a local JWKS, test policy match and mismatch, expiry, a different `aud` and `iss`, a self-hosted runner, reuse, and logs~~
5. ~~`minpm trust add/list/remove`~~
6. ~~Expired-token cleanup in `scheduled`~~
7. ~~Operations doc: a GitHub Actions workflow example, the subpath constraint, and `--loglevel verbose` debugging~~ ([Publishing from CI](../operations/ci-publishing.md))

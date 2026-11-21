# Publishing from CI (trusted publishing)

Makes `npm publish` on GitHub Actions publish to minpm without a token stored in a CI secret ([ADR-07](../adr/ADR-07-ci-oidc-trusted-publishing.md)).
It is the same approach as [trusted publishing](https://docs.npmjs.com/trusted-publishers) on npmjs.com. The CI-side setup matches npmjs.com too.

1. The job obtains an OIDC JWT from GitHub (`permissions: id-token: write`).
2. `npm publish` calls `POST /-/npm/v1/oidc/token/exchange/package/<name>` with that JWT.
3. minpm checks the JWT signature and the trust policy, and returns a 15-minute `publish` token that can be used for **that one package only**.
4. npm publishes with that token.

## Requirements

- `REGISTRY_URL` must be the **host root** (`https://npm.example.com/`). It does not work on a subpath (`https://example.com/npm/`) (see "Subpath deploys" below).
- npm CLI 11.5.1 or newer, Node 22.14.0 or newer.
- A GitHub-hosted runner. Self-hosted runners and a GitHub Enterprise custom issuer are not supported (same as npmjs.com).
- The publish command is `npm publish`. We have not confirmed that pnpm, Yarn, or Bun perform the same exchange. A project that uses those package managers still uses `npm publish` for the publish step only.
- The deploy must have an `AUTH_RATE_LIMIT` binding ([deploy contract](deploy.md#env-contract)). Without it, the exchange is 503.
- One `npm publish` makes one exchange call, and the exchange has a per-IP, per-route request limit. With the example config (`simple: { limit: 10, period: 60 }`),
  when one job publishes more than 10 packages within one minute, the 11th onward gets 429, and npm quietly falls through to a stored token and fails with 401.
  If a workspace or monorepo publishes from one job, raise `limit` in the deployment project's `ratelimits` comfortably above the number of packages, or split publishing across jobs.
  GitHub-hosted runners share IP ranges across many organizations, so do not set the limit too low.

## 1. Register a trust policy (operator)

Run this from the same directory as [Preparing to run the CLI](deploy.md#preparing-to-run-the-cli). The policy is written to D1 with `wrangler d1 execute`.

```sh
minpm trust add @acme/ui --github acme/ui --workflow release.yml
minpm trust add @acme/ui --github acme/ui --workflow release.yml --environment npm   # also require a GitHub environment
minpm trust list [@acme/ui]
minpm trust remove <id>
```

| Option                  | OIDC claim compared                                                            |
| ----------------------- | ------------------------------------------------------------------------------ |
| `<package>`             | Package name in the request path                                               |
| `--github <owner/repo>` | `repository_owner`, `repository`                                               |
| `--workflow <file>`     | File name in `workflow_ref`. Use only the file name under `.github/workflows/` |
| `--environment <name>`  | `environment`. If omitted, it is not checked                                   |

- Every value is compared exactly, case-sensitive. There are no wildcards.
- Policies are per package (at most 10 per package). If one repository publishes several packages, register each package.
- A package can be registered before it exists. The first publish can come from CI.
- `--workflow` is the workflow file of the job that runs `npm publish`. If that is a reusable workflow called via `workflow_call`,
  write the caller workflow file (same as npmjs.com).
- Deleting a policy does not remove a token already issued (at most 15 minutes). To cut it off immediately, use `minpm token revoke --subject <sub>`.
  `sub` looks like `repo:acme/ui:ref:refs/heads/main` or `repo:acme/ui:environment:npm` (the SUBJECT column of `minpm token list`).

## 2. GitHub Actions workflow

```yaml
# .github/workflows/release.yml
name: release
on:
  push:
    tags: ["v*"]

permissions:
  contents: read
  id-token: write # npm needs this to obtain an OIDC JWT

jobs:
  publish:
    runs-on: ubuntu-latest
    # environment: npm   # same name if the policy set --environment
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
      - run: npm install -g npm@latest # 11.5.1 or newer
      - run: npm ci
      - run: npm publish
```

Set the registry in the repository `.npmrc`. Do not add a token line.

```ini
@acme:registry=https://npm.example.com/
```

- Installing a private dependency (`npm ci`) still needs a `read` token. Trusted publishing covers publish only (same as npmjs.com).
  Store the `read` token as a secret and use a `//npm.example.com/:_authToken=${NODE_AUTH_TOKEN}` line only on the install step.
- If the exchange succeeds, npm overwrites that registry's `_authToken` with the token it received. Even if the same job has a `read` token line, publish uses the exchanged token.

## When it fails

If the exchange fails, npm does **not** raise an error and tries to publish with the existing credentials. With no token, it ends in 401.
The cause shows up in `npm publish --loglevel verbose`.

```text
npm http fetch POST 401 https://npm.example.com/-/npm/v1/oidc/token/exchange/package/@acme%2fui 45ms
npm verbose oidc Failed token exchange request with body message: OIDC token exchange error - unauthorized
```

`POST 429` means the request limit was hit (see "Requirements" above). A 401 does not distinguish the reason. Check the stage on `oidc exchange rejected` in the Worker logs (`wrangler tail`, Workers Logs).

| `stage`  | Meaning                                                     | What to check                                                                     |
| -------- | ----------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `jwt`    | Signature, `iss`, `aud`, expiry, or a required claim failed | `id-token: write`, the `REGISTRY_URL` hostname, a GitHub-hosted runner            |
| `runner` | Self-hosted runner                                          | Switch to a GitHub-hosted runner                                                  |
| `policy` | No policy matches this package                              | `repository`, `workflowRef`, and `environment` in the log, and `minpm trust list` |
| `replay` | The same JWT was exchanged twice                            | Usually a retry. Run again in a new job                                           |

The `jwt` stage is before the signature is confirmed, so claims are not logged. The JWT and the issued token are not logged at any stage.

## Subpath deploys

npm builds the exchange URL with `new URL('/-/npm/v1/...', registry)`, which drops the `REGISTRY_URL` subpath.
`https://example.com/npm/` is sent to `https://example.com/-/npm/v1/oidc/token/exchange/package/...`, so it does not reach minpm.

- A subpath deploy uses an operator-issued `publish` token as a secret ([Day-to-day tokens](deploy.md#day-to-day-tokens)).
- Do not set `id-token: write` on the publish job of such a deploy. If you do, npm sends the OIDC JWT as a Bearer token to **another service**
  that answers at the host root. That JWT is valid for a few minutes, and its `aud` is `npm:<hostname>`.

## Exchanged token

| Field        | Value                                  |
| ------------ | -------------------------------------- |
| Permission   | `publish`                              |
| Package      | The one package that was requested     |
| Lifetime     | 15 minutes                             |
| `subject`    | OIDC `sub`                             |
| `label`      | `github:<owner>/<repo>` (`npm whoami`) |
| `issued_via` | `oidc`                                 |

The same JWT can be exchanged only once. cron (`scheduled`) deletes exchanged-token rows 30 days after expiry.

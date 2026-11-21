# Deploy (spec §8.1)

> Draft. When `minpm deploy` is implemented (M3), it replaces the manual procedure below.
> `@minpm/*` is not on public npm yet. For now, publish to the operator's private registry and install from there ([Release](release.md)).

The deployment is owned by the user's Cloudflare account. Do not hand the operator platform-wide Cloudflare credentials.

## Procedure

1. The user logs in with their own Cloudflare account and approves deploy permission.
2. Create an R2 bucket, a D1 database, and a Worker, or attach existing resources.
3. Apply D1 migrations and inject the `TOKEN_PEPPER` secret. Keep the same pepper value for token issuance as well.
4. Create the first admin token locally with the operator CLI (`minpm token create`) and record only the hash in D1. The plaintext is printed once.
5. Check `/-/ping` at the `REGISTRY_URL` address.
6. Issue day-to-day publish and read tokens, configure `.npmrc`, and run an npm publish/install smoke test.

Commands for each step are in [First deploy](#first-deploy-manual-v01), [First admin token](#issuing-the-first-admin-token), [Client setup](#client-setup-npmrc), and [smoke test](#smoke-test) below.
To rehearse the same flow without an account, see [Local rehearsal](#local-rehearsal).

## Deploy modes

| Mode                                  | Use                                                                                                                         |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Separate deployment project (default) | Production. Install `@minpm/worker` from npm and deploy with your own `wrangler.jsonc`. Do not edit the minpm source.       |
| This repository's `apps/worker`       | Local development and trials. `apps/worker/wrangler.jsonc` is a dev and test config, so do not put production values in it. |

Production settings (address, resource names) stay in the deployment project. minpm is consumed by bumping the package version.
Forking this repository and editing `apps/worker/wrangler.jsonc` conflicts on that config every time you take upstream.

## Deployment project

[`examples/deployment/`](../../examples/deployment/) is the minimal shape. Copy it to a new repository and replace the `example.com` address and resource names.

| File             | Contents                                                                |
| ---------------- | ----------------------------------------------------------------------- |
| `package.json`   | `@minpm/worker`, `@minpm/metadata-d1` (the same version), `wrangler`    |
| `wrangler.jsonc` | Address and route, bindings, cron, migration path, `workers_dev: false` |
| `src/index.ts`   | `export { default } from "@minpm/worker";`                              |

- The `@minpm/worker` default export is the Worker handler object. `fetch` is the npm-compatible HTTP API. `scheduled` is STAGING reconcile (§5.2).
- `@minpm/*` packages are published as unbuilt TypeScript source, and `wrangler deploy` (esbuild) bundles them.
- Depend on `@minpm/metadata-d1` directly. D1 migrations live in that package's `migrations/`, and `migrations_dir` points at
  `node_modules/@minpm/metadata-d1/migrations`. A transitive dependency is not placed directly under `node_modules` with pnpm or Bun's isolated linker.
- Pin the two packages to the **same version**, with no `^`. If the versions drift, the migrations that get applied will not match the schema the Worker code expects.

### Env contract

Bindings `@minpm/worker` reads. The deployment project's `wrangler.jsonc` uses these names as-is.
A minpm release that renames them is treated as an incompatible change.

| Binding              | Kind          | Contents                                                                                                                                  |
| -------------------- | ------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `BLOBS`              | R2 bucket     | Tarball source of record (§3.1). Do not open public access (§6.1).                                                                        |
| `DB`                 | D1 database   | Source of truth for packages, versions, tags, and token hashes (ADR-02). Migrations are `@minpm/metadata-d1/migrations`.                  |
| `REGISTRY_URL`       | var           | Public address of the registry. See [Choosing the registry address](#choosing-the-registry-address) below.                                |
| `TOKEN_PEPPER`       | secret        | Pepper for the token keyed hash (§6.1). Put it in as a secret, not a var, and declare it in `secrets.required`.                           |
| `ACCESS_TEAM_DOMAIN` | var           | Cloudflare Access team domain (`<team>.cloudflareaccess.com`) that protects the `minpm login` approval page. If empty, `/-/web/*` is 403. |
| `ACCESS_AUD`         | var           | AUD tag of that Access application (64 hex characters).                                                                                   |
| `AUTH_RATE_LIMIT`    | Rate Limiting | Per-IP request limit for `/-/auth/*`, which is accepted without auth. If absent, those endpoints close with 503.                          |

- Worker `name`, `bucket_name`, and `database_name` may change. Only the binding names are fixed.
- Set `triggers.crons`. Without it the `scheduled` handler is never called, and STAGING reconcile does not run.
- Do not set `compatibility_date` earlier than the value in `apps/worker/wrangler.jsonc` of the minpm version tag you use. If there are `compatibility_flags`, match those too.
- To typecheck the deployment project with `tsc`, generate `Env` with `wrangler types`. The tsconfig needs `allowImportingTsExtensions` and
  `@types/validate-npm-package-name`, because the `@minpm/*` TypeScript sources are typechecked along with it. `wrangler deploy` does not need this.

## Choosing the registry address

Put the registry's public address in `vars.REGISTRY_URL` in the deployment project's `wrangler.jsonc`, and attach a route to the same address.

```jsonc
"workers_dev": false,
"preview_urls": false,
"routes": [{ "pattern": "npm.example.com", "custom_domain": true }],
"vars": { "REGISTRY_URL": "https://npm.example.com/" }
```

- A subpath (`https://example.com/npm/`) means the Worker handles only requests under that path.
  Attach the route to the same path: `{ "pattern": "example.com/npm/*", "zone_name": "example.com" }`.
- **Set it before the first install.** Tarball URLs are recorded as-is in the lockfile, so changing it later means updating existing lockfiles (§8.2).
- **Turn off `workers_dev` and `preview_urls`.** The Worker does not check the request host, so if they are on, the same registry is also open at `*.workers.dev`.
  If `REGISTRY_URL` is left empty, the request origin is used, and different clients can record different URLs in lockfiles.
- Vars changed in the dashboard are overwritten by this file on the next `wrangler deploy`. Set them in this file.

## First deploy (manual, v0.1)

Run one step at a time from the deployment project directory. Do not paste the blocks in all at once.

**1. Install and log in**

```sh
bun install                                        # or npm install
bunx wrangler login
```

**2. Create D1 and apply migrations.** Create the schema before the route is open.
If you do not do this before deploy, from the first deploy until migrations run the Worker handles requests and cron against a D1 with no tables.

```sh
bunx wrangler d1 create minpm-metadata --no-update-config   # same name as database_name in wrangler.jsonc
bunx wrangler d1 migrations apply DB --remote               # if database_id is absent, it looks up database_name
```

You do not have to put `database_id` in `wrangler.jsonc`. If a D1 with the same `database_name` exists, `wrangler deploy` connects it instead of creating a new one.

**3. Create `TOKEN_PEPPER` and store it.** A new Worker does not deploy if a secret in `secrets.required` is missing, so send it with the first deploy.
A Cloudflare secret cannot be read back, and **the CLI must use the same value every time it issues a token** ([the pepper must be the same value for the worker and the CLI](#token_pepper-must-be-the-same-value-for-the-worker-and-the-cli)).
So create a file that contains only the value, outside the project, and derive the secret file you give `wrangler` from it.

```sh
pepper="$HOME/.config/minpm/token-pepper"          # outside the project. a path that is not committed
mkdir -p "$(dirname "$pepper")"
(umask 077; openssl rand -hex 32 > "$pepper")      # one line, the value only. do not prefix it with 'TOKEN_PEPPER='
cat "$pepper"                                      # also copy this value into a secret store

secrets="$(mktemp)"                                # temporary .env-format file for wrangler
printf 'TOKEN_PEPPER=%s\n' "$(cat "$pepper")" > "$secrets"
```

- `$pepper` (value only) is for the CLI's `--pepper-file`. `$secrets` (one line, `TOKEN_PEPPER=<value>`) is for `wrangler deploy --secrets-file`.
  **Do not swap the two formats.** `--pepper-file` reads the whole file as the pepper and strips only one trailing newline (see the [`.dev.vars` format caveat](#token_pepper-must-be-the-same-value-for-the-worker-and-the-cli) below).
- Copy this value to a secret store (a password manager or similar). The operator decides whether to keep or delete the `$pepper` file.
  If you delete it, every issuance has to take the value back out of the store and pass it again as a file or the `TOKEN_PEPPER` environment variable.
  Do not delete it before issuing the first admin token.

**4. Deploy.** Run in the same shell after you have finished storing it.

```sh
bunx wrangler deploy --secrets-file "$secrets"     # connects the D1 created in step 2; creates the R2 bucket if it does not exist
rm "$secrets"                                      # delete only the temporary secret file. $pepper is used in step 5
curl https://npm.example.com/-/ping
```

- To check the config and the bundle without an account, use `bunx wrangler deploy --dry-run --outdir dist` (the example's `bun run check`).
- Later deploys are just `bunx wrangler deploy`. A deploy does not delete secrets.
- Changing `TOKEN_PEPPER` makes existing token hashes mismatch, so every issued token must be created again (see symptoms and recovery below).
  Restoring onto another account and keeping existing tokens requires the same value.

**5. Issue the first admin token.** Follow [Issuing the first admin token](#issuing-the-first-admin-token) below.

## `TOKEN_PEPPER` must be the same value for the worker and the CLI

A token is stored in D1 only as the hash `HMAC-SHA256(TOKEN_PEPPER, secret)`. If the pepper the CLI used at issuance differs from the `TOKEN_PEPPER` secret the Worker uses to verify, the hashes do not match.

**Symptom.** `minpm token create` succeeds (exit code 0) and prints a token, but every request with that token is `401 {"error":"unauthorized"}` (`E401` from npm).
The CLI cannot know the Worker's pepper, so it cannot detect the mismatch at issuance time. Expiry, revocation, and an `.npmrc` mistake are the same 401, so the response does not distinguish the failure reason.

**Check.** Call `/-/whoami` with the issued token.

```sh
curl -sS -H "Authorization: Bearer $MINPM_TOKEN" https://npm.example.com/-/whoami
# ok: {"username":"<label>"}    pepper mismatch and similar: {"error":"unauthorized"}
```

**Recovery.** Issue the token again with the correct pepper, and revoke the bad one.

```sh
minpm token list                                   # find the id of the bad token
minpm token revoke <id>
minpm token create --label bootstrap-admin --permission admin --pepper-file "$pepper"
```

If the Worker-side pepper must change, change it with `wrangler secret put TOKEN_PEPPER`, but then **every existing token returns 401, so issue them all again.**
Giving the CLI the matching value is usually easier than changing the secret.

**`.dev.vars` format caveat.** `--pepper-file` reads the whole file as the pepper. If you give it a file that contains one `TOKEN_PEPPER=<value>` line, as `.dev.vars` and a `--secrets-file` file do,
the whole string `TOKEN_PEPPER=<value>` becomes the pepper and no longer matches the Worker's value (`<value>`). The symptom above still happens (issuance succeeds, then every request is 401).
This behavior was confirmed in the CLI code. Give `--pepper-file` a file that contains only the value, and give `wrangler` a file in the `TOKEN_PEPPER=<value>` format.

## Issuing the first admin token

The first admin token is created on the same path as any other token. There is no separate bootstrap endpoint. The CLI creates the token locally and records **only the hash** in D1 with `wrangler d1 execute`.
(This path is a temporary default from the ADR-06 draft and the M1 plan.)

### Preparing to run the CLI

`@minpm/cli` is not published to npm yet. For now, build and run it from this repository.

```sh
# in the minpm repository
bun install
bun run --filter @minpm/cli build                  # produces apps/cli/dist/index.mjs

# from the deployment project directory (shorten it with a shell function)
minpm() { node "<path-to-the-minpm-repository>/apps/cli/dist/index.mjs" "$@"; }
```

- **Run it from the deployment project directory.** The CLI walks upward from the current directory looking for `node_modules/.bin/wrangler`, and if it finds none it uses `wrangler` on `PATH` (it does not download one).
  wrangler resolves the `DB` binding from the wrangler config (`wrangler.jsonc`) in the current directory, so running from another directory fails to find the config or wrangler.
  To use a config in another location, pass `--config <path>` (a value starting with `-` is rejected. Prefix a relative path with `./`).
- Writing to remote D1 needs wrangler auth: either `wrangler login`, or `CLOUDFLARE_API_TOKEN` (and `CLOUDFLARE_ACCOUNT_ID` if needed) in the environment.
- How to install and run `@minpm/cli` after it is published is not decided. This document does not assert the post-publish workflow.

### Creating the admin token

The token plaintext is printed **once, on stdout**. Do not discard it. Capture it in a shell variable or a secret store.

```sh
MINPM_TOKEN="$(minpm token create --label bootstrap-admin --permission admin --pepper-file "$pepper")"
```

- The summary (id, label, permission, scopes, expiry time) goes to **stderr**. The plaintext is not stored in D1 (only the hash), so if you lose it you cannot see it again. Issue a new one and revoke the old one.
- The plaintext is printed only after the D1 write succeeds. If `wrangler` fails, the plaintext is not printed. If the failure message says the row may have been written, check with `minpm token list` and `revoke` it if it is there.
- The default target is remote D1. `--database DB` is resolved as a binding in the wrangler config. On a deployment project that has only `database_name` and no `database_id`,
  how `d1 execute --remote` finds the target has not been verified on a real account (it is assumed to match `migrations apply`). If it fails, pass `--database minpm-metadata` or the id.
- Keep `$MINPM_TOKEN` only as a shell variable. Do not leave the plaintext in a file or in shell history.
- Run later `minpm token ...` commands the same way, from the same directory.

`token create` options (values confirmed with `minpm token create --help`)

| Option                 | Meaning                                                                                                                                                                |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--label <label>`      | Required. A human-readable name. Returned as `username` from `/-/whoami`.                                                                                              |
| `--permission <level>` | `read` (default), `publish`, `admin`. Rank is read < publish < admin, and a higher rank includes the lower ones.                                                       |
| `--scope <scope...>`   | Limit the package scopes this token may access (for example `--scope @acme`). Omit for no limit. An unscoped package cannot be accessed with a scope-restricted token. |
| `--expires-in <days>`  | Lifetime in days, a positive integer. Omit for the per-permission default. Rejected if it exceeds the maximum.                                                         |
| `--subject <subject>`  | The token's subject. Used to revoke them together with `revoke --subject`.                                                                                             |
| `--pepper-file <path>` | A pepper file that contains only the value. If omitted, reads the `TOKEN_PEPPER` environment variable. Fails if both are missing.                                      |
| `--database <name>`    | D1 database name, binding, or id. Default `DB`.                                                                                                                        |
| `--config <path>`      | Path to the wrangler config file.                                                                                                                                      |
| `--local`              | Write to local D1 instead of remote. For [local rehearsal](#local-rehearsal). Omit for remote (`--remote`).                                                            |

Lifetime by permission (`TOKEN_TTL_DAYS`). A token with no expiry cannot be created.

| Permission | Default | Max      |
| ---------- | ------- | -------- |
| `read`     | 90 days | 180 days |
| `publish`  | 30 days | 90 days  |
| `admin`    | 7 days  | 30 days  |

### Listing and revoking

```sh
minpm token list                                   # id, label, subject, permission, scope, state (active/expired/revoked), expiry
minpm token revoke <id>                            # revoke immediately
minpm token revoke --subject <subject>             # revoke every not-yet-revoked token for the subject
```

`list` does not show the hash or the plaintext. `revoke` takes exactly one of `<id>` and `--subject`, and exits 1 if there is no token to revoke.
This document does not guarantee the shape of remote `--json` output.

### Day-to-day tokens

The admin token has a short lifetime (7 days by default) and the broadest permission. For day-to-day work, issue a separate token with only the permission you need.

```sh
MINPM_PUBLISH_TOKEN="$(minpm token create --label ci-publish --permission publish --scope @acme --pepper-file "$pepper")"
MINPM_READ_TOKEN="$(minpm token create --label dev-read --permission read --scope @acme --pepper-file "$pepper")"
```

- A publish token includes read. Give a read token to an environment that only installs.
- Give each person or CI a distinct `--subject` and `--label`, so a leak can be revoked all at once with `revoke --subject`.
- When expiry approaches, issue a new token and rotate. The response does not distinguish revocation, expiry, and insufficient permission (401 or 403).

## Self-service login (`minpm login`)

How a member receives their own `read` token without going through an operator ([ADR-06](../adr/ADR-06-token-issuance.md)).
They log in with Cloudflare Access in the browser and approve. The CLI receives the token and writes `~/.npmrc`. The token plaintext does not appear in the browser, the clipboard, or the terminal.
This does not grant publish permission. An operator issues a `publish` token with the procedure above.

The Access setup steps below follow Cloudflare's docs and have not been verified with a real account from this repository.

1. In the Zero Trust dashboard, create a self-hosted Access application. The domain is the host of `REGISTRY_URL`, and the path is `-/web/` under it.
   Example: if `REGISTRY_URL` is `https://npm.example.com/`, use `npm.example.com/-/web/*`. If it is `https://example.com/npm/`, use `example.com/npm/-/web/*`.
2. Put the people who may receive a token (email, IdP group) in the policy. This policy is "who may install packages".
3. Put the application's AUD tag and the team domain in `ACCESS_AUD` and `ACCESS_TEAM_DOMAIN` in the deployment project's `wrangler.jsonc`, and deploy again.

- **Do not put Access in front of the whole registry.** Package managers cannot handle an SSO login, so npm API paths authenticate only with a minpm token.
  If an Access application already covers a parent domain (`*.example.com`, `example.com`), the registry address is subject to that policy too, and install and publish redirect to a login page.
  In that case, put a Bypass policy on the registry path and protect only `/-/web/*` with the application above. A request Access blocks in front never reaches the Worker, so it cannot be fixed on the Worker side.
- The Worker itself verifies the signature, `iss`, `aud`, and `exp` of the `Cf-Access-Jwt-Assertion` header Access attaches. Turning on `workers_dev` or `preview_urls` creates an address that does not go through Access, so for this feature they **must** be off.
- Keep the `AUTH_RATE_LIMIT` binding under `ratelimits` at the values in `examples/deployment/wrangler.jsonc`. The limit (`simple.limit`) may be changed.

Members log in like this.

```sh
minpm login --registry https://npm.example.com/ --scope @acme
```

- It writes `//npm.example.com/:_authToken=<token>` and `@acme:registry=…` to `~/.npmrc` (or `NPM_CONFIG_USERCONFIG`) and sets the file mode to `0600`.
- The token received is `read`, for 90 days. When it expires, run `minpm login` again. `username` from `/-/whoami` is the Access email.
- On a machine with no browser, such as over SSH, `--no-browser` can print the URL, but the address it returns to after approval is that machine's `127.0.0.1`, so a browser on another machine cannot finish the flow. The device flow (`minpm login --device`) does not exist yet.
- Removing a person from the Access policy does not remove tokens they already hold. Revoke that person's tokens all at once with `minpm token revoke --subject <email>`.
- If the project `.npmrc` has an auth line for the same registry (`//npm.example.com/:_authToken=${MINPM_TOKEN}`), that line takes precedence over the user `.npmrc`.
  If `MINPM_TOKEN` is empty, you get `E401` even after `minpm login`. For people who use `minpm login`, leave only the `@acme:registry=…` line in the project `.npmrc`.

## Client setup (`.npmrc`)

Put a per-scope registry line and an auth line in the project or user `.npmrc`.

```ini
@acme:registry=https://npm.example.com/
//npm.example.com/:_authToken=${MINPM_TOKEN}
```

- Do not write the token plaintext into the file. Use environment substitution (`${MINPM_TOKEN}`). The file can be committed without leaving a secret.
  If an auth line is present and `MINPM_TOKEN` is unset or empty, install and publish fail with `E401`. `ENEEDAUTH` (`need auth`) happens only when there is no auth line for that registry at all (a directory with no `.npmrc`, or an auth line whose host or path does not match).
- The auth line's host and path must match `REGISTRY_URL`, **including the trailing `/`.** If they differ, the token is not attached and you get a 401.
- A subpath registry (`REGISTRY_URL` of `https://example.com/npm/`) includes the path.

  ```ini
  @acme:registry=https://example.com/npm/
  //example.com/npm/:_authToken=${MINPM_TOKEN}
  ```

- Only the `@acme` scope goes to this registry. Everything else goes to npmjs. An unscoped package does not use this registry.
  Pointing everything at this registry with `registry=` cannot handle packages that come from npmjs. M1 has no public proxy (P1).

## smoke test

Check that the deployed registry is usable from the npm client. **Versions are immutable, so the smoke-test package and version cannot be deleted.** Use a dedicated name that does not collide with a production package (for example `@acme/minpm-smoke`).

```sh
export MINPM_TOKEN="$MINPM_PUBLISH_TOKEN"          # a publish token or higher. if the token is scope-limited, it must match the package scope
REG=https://npm.example.com/                       # same as REGISTRY_URL, including the trailing /

# 1. create the package and .npmrc and check auth (in a temp directory)
mkdir /tmp/smoke-pub && cd /tmp/smoke-pub
cat > package.json <<'EOF'
{ "name": "@acme/minpm-smoke", "version": "0.0.1", "description": "minpm smoke test" }
EOF
echo "module.exports = 'ok';" > index.js
cat > .npmrc <<'EOF'
@acme:registry=https://npm.example.com/
//npm.example.com/:_authToken=${MINPM_TOKEN}
EOF
npm whoami --registry "$REG"                       # must print the token label. run it from this directory, which has the .npmrc created above

# 2. publish
npm publish

# 3. install from a new directory
mkdir /tmp/smoke-install && cd /tmp/smoke-install
cp /tmp/smoke-pub/.npmrc .
npm init -y > /dev/null
npm install @acme/minpm-smoke                      # there is no audit endpoint, but npm ignores the 404 and finishes the install. --no-audit is optional and only skips an unnecessary request
grep -A2 '"node_modules/@acme/minpm-smoke"' package-lock.json   # check that resolved looks like $REG@acme/minpm-smoke/-/minpm-smoke-0.0.1.tgz

# 4. republishing the same version must be rejected
cd /tmp/smoke-pub && npm publish                   # success is failing with "You cannot publish over the previously published versions: 0.0.1."
```

- The quotes in `.npmrc`'s `<<'EOF'` keep the shell from expanding `${MINPM_TOKEN}`, so it is written as-is (npm substitutes the environment variable when it reads the file). Confirm the token plaintext did not land in the file.
- Run `npm whoami` and `npm publish` from the directory that has the `.npmrc`. The `--registry` in step 1 checks auth without a scope setting, and the token is attached only if the current directory's `.npmrc` has an auth line.
- Republishing the same version (step 4) is rejected by the client after npm reads the packument, so no PUT is sent to the server.

Common failures

| Symptom                                     | Cause                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `401` / `E401` (`{"error":"unauthorized"}`) | `TOKEN_PEPPER` mismatch (the section above), token expiry or revocation, an empty `MINPM_TOKEN`, or an `.npmrc` host, path, or trailing `/` that differs from `REGISTRY_URL`. The reason is not distinguished. Check the token alone with `/-/whoami` first.                                                            |
| `403` / `E403`                              | Insufficient permission (publish with a read token), or the token scope differs from the package scope (a scope-restricted token also cannot access an unscoped package).                                                                                                                                               |
| `409` / `E409`                              | The same name and version already exists or a publish is in progress. Versions are immutable, so bump the version. npm usually rejects this in the client first, with `You cannot publish over the previously published versions`. The server's 409 shows up for a client that does not preflight, or for a direct PUT. |
| `dist.tarball` host differs                 | `REGISTRY_URL` is empty or different. The request origin is recorded in the lockfile. Fix `vars.REGISTRY_URL` in `wrangler.jsonc`, deploy again, and update the lockfile.                                                                                                                                               |

## Local rehearsal

You can rehearse the same flow (migration → token issuance → publish/install) locally, with no Cloudflare account. It uses this repository's `apps/worker` and Miniflare.

```sh
# 1. from the root of this repository
bun install
bun run --filter @minpm/cli build
cp apps/worker/.dev.vars.example apps/worker/.dev.vars          # TOKEN_PEPPER=change-me-local-only
printf '%s\n' 'change-me-local-only' > /tmp/minpm-local-pepper   # the value from .dev.vars only. if you changed the value, use the same one

# 2. migrate local D1
bun run --filter @minpm/worker db:migrate:local

# 3. issue a token into local D1 (run from apps/worker)
cd apps/worker
MINPM_TOKEN="$(node ../cli/dist/index.mjs token create --local --label local-admin --permission admin --pepper-file /tmp/minpm-local-pepper)"
export MINPM_TOKEN

# 4. run the server in another terminal (from the root)
bun run --filter @minpm/worker dev                 # http://127.0.0.1:8787/
```

- `.dev.vars` and `.wrangler/state` (local D1 and R2) are relative to the directory that holds the wrangler config (`apps/worker`). The CLI must also run from `apps/worker` to write the same local D1.
- A token inserted with `--local` is visible to a running `wrangler dev` without a restart.
- `wrangler d1 migrations apply --local` applies with no prompt, even when non-interactive.
- `.dev.vars` is `TOKEN_PEPPER=<value>` format, and `--pepper-file` gets a file that contains only the value (see the caveat above). Make a separate one-line value file, as in the example, or use the `TOKEN_PEPPER` environment variable.
- publish/install matches the smoke test above, but use the address `http://127.0.0.1:8787/` and write `.npmrc` as `@acme:registry=http://127.0.0.1:8787/`, `//127.0.0.1:8787/:_authToken=${MINPM_TOKEN}`.
  `REGISTRY_URL` is empty, so `dist.tarball` uses the request origin (`http://127.0.0.1:8787/`). There is no audit endpoint, but npm ignores the 404 and finishes the install, so `--no-audit` is optional and only skips an unnecessary request.
- This local flow is verified by the automated test in `tests/e2e` (`tests/e2e/test/install-matrix.test.ts`).
  That e2e uses the system `npm` binary and a local `wrangler dev` (local D1 and R2 in a temp directory) and runs by default under `bun run test` and `bun run check`. Set `MINPM_E2E=0` to skip the real npm tests.

## Not done in M1

Current scope, confirmed from the code (`apps/worker/src/routes/`, `apps/cli/src/index.ts`). An error or a no-op below is expected.

- `npm dist-tag add|rm|ls`: the dist-tag routes (`GET/PUT/DELETE /-/package/{name}/dist-tags[/{tag}]`) exist, but the usecase is not implemented, so they return 501 (M2). `latest` (or `npm publish --tag`) is recorded at publish time.
- pnpm, Yarn, and Bun: verified in M2. M1 verifies npm only.
- `minpm deploy`, `doctor`, `reconcile`, and `backup`: the commands are registered but not implemented (M3). Deploy with the wrangler procedure in this document.
- Auth uses a Bearer token only. There is no `npm login` web flow. Self-service issuance is `minpm login` (loopback) only, and `--device` does not exist.
  CI publish can use npm trusted publishing ([Publishing from CI](ci-publishing.md)). Only a host-root deploy and GitHub Actions are supported.
- `minpm login` writes `~/.npmrc` only. Yarn Modern (`~/.yarnrc.yml`) is added when Yarn is verified in M2.
- There is no public proxy (an npmjs stand-in) and no unpublish.

The procedure for upgrading a minpm version is in [Upgrade](upgrade.md).

## Trial deploy from this repository

`apps/worker/wrangler.jsonc` is for local development (`wrangler dev`), tests (vitest), and trial deploys. Do not put production values in this file, and do not commit them.

```sh
cd apps/worker
bun run wrangler deploy --dry-run --outdir dist    # check config and bundle with no account (same as CI)
bun run wrangler login
bun run wrangler d1 create minpm-metadata --no-update-config
bun run wrangler d1 migrations apply DB --remote
bun run wrangler deploy --secrets-file <file containing one TOKEN_PEPPER=<value> line>   # first trial deploy
```

The order matches the first deploy above. Apply migrations first, store the pepper in a value-only file, build the secret file from that same value, and issue the token.
Issue the token from `apps/worker` with `--config wrangler.jsonc` (the default).

## Checks

- The R2 bucket must have no public URL (r2.dev, custom domain) (§6.1).
- Confirm private responses carry `Cache-Control: private, no-store`.
- Confirm the registry does not respond on `*.workers.dev` or a preview URL.

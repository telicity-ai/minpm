# ADR-06: Token model and issuance paths

- Status: accepted (token format, expiry, Bearer auth, and the operator CLI are in M1; `minpm login` is implemented in [#3](https://github.com/telicity-ai/minpm/issues/3))
- Related: spec §6.1 (tokens), §6.2 (`npm login` unsupported), INV-4, ADR-02

## Context

A team running minpm has to give registry access to organization members and to CI. Issuing tokens one by one with `minpm token create`
leaves the following problems.

- As the number of people grows, the operator owns both issuance and re-issuance.
- There is no defined path for handing a token plaintext to a person. Copy and paste is exposed to clipboard attacks from browser extensions and similar.
- CI has to store a long-lived publish token.
- §6.1 requires "prefix lookup + constant-time comparison", but the token format and the lookup key had not been settled.

Package managers (npm, pnpm, Yarn Modern, Bun) have no auth method other than sending `.npmrc`'s `_authToken` as `Authorization: Bearer`.
They cannot share an SSO redirect, and they cannot share a Cloudflare Access service-token header. There is also no plugin approach they can all use
(npm and Bun have no plugins; only Yarn and pnpm have partial support).

## Decision

### 1. The registry API has one credential: a minpm token

npm API paths (packument, tarball, publish, dist-tag, whoami) authenticate only with a minpm token (Bearer).
Cloudflare Access is not placed on these paths. Other credentials (an Access JWT, an OIDC JWT) are used **only to obtain** a minpm token.

| Credential            | Issued by                            | Used at                                                                                         | Check                                                                 |
| --------------------- | ------------------------------------ | ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| minpm token           | CLI, SSO self-service, OIDC exchange | npm API paths                                                                                   | Worker: id lookup + constant-time compare of the pepper-keyed hash    |
| Cloudflare Access JWT | Cloudflare Access (org IdP login)    | `/-/web/*`                                                                                      | Worker: signature (team JWKS), `iss`, `aud`, `exp`                    |
| CI OIDC JWT           | GitHub Actions and others            | `/-/npm/v1/oidc/token/exchange/package/{name}` ([ADR-07](ADR-07-ci-oidc-trusted-publishing.md)) | Worker: signature (provider JWKS), `iss`, `aud`, `exp` + trust policy |

Permissions use the `read` < `publish` < `admin` rank plus package limits (scope and package allow-lists, `registry-core/src/domain/policy.ts`).
Per-package allow and the storage shape (columns and `token_grants`) are settled in [ADR-07](ADR-07-ci-oidc-trusted-publishing.md) §5.

JWT signature verification uses [`jose`](https://github.com/panva/jose). Implementing JWKS fetch and cache, algorithm pinning, and `exp` / `nbf` clock skew
ourselves would grow the security-sensitive code. jose has no dependencies and uses only Web Crypto, so it runs on Workers as-is.
Access is Cloudflare-specific, so the verification code stays in `apps/worker`, and jose is a runtime dependency of the worker only.

### 2. Token format: `minpm_<id>_<secret>`

```
minpm_<id: 16 lowercase base32 chars>_<secret: 43 base62 chars (about 256 bits)>
```

- Both parts use an alphabet with no `_` (lowercase base32, base62). Splitting on `_` therefore always yields three pieces,
  and one double-click in a terminal selects the whole token. base64url contains `_` and `-`, so it is not used.
- `id` is a public identifier. It is looked up in one query on D1 `tokens.public_id` (UNIQUE). This is the "prefix lookup" in §6.1.
- `secret` is hashed with `HMAC-SHA256(TOKEN_PEPPER, secret)` and compared in constant time with `token_hash`. The plaintext is not stored.
- The `minpm_` prefix lets secret scanning (a GitHub custom pattern, and similar) and log masking recognize the token.
- A bad format, a missing id, and a hash mismatch all return the same 401. The response and the logs do not distinguish which step failed.
- Format parsing and validation live in `registry-core/src/domain/token.ts`. Hash computation (Web Crypto) is runtime-neutral, so it lives in the same place.

### 3. Token delivery does not pass through a screen

| Audience          | Method                                                                                                                | Does the token plaintext appear in the browser or clipboard? |
| ----------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Developer machine | `minpm login`: loopback redirect + PKCE (RFC 8252)                                                                    | No                                                           |
| SSH, remote env   | `minpm login --device`: device authorization flow (RFC 8628)                                                          | No                                                           |
| CI                | npm trusted publishing: exchange an OIDC JWT for a short-lived token ([ADR-07](ADR-07-ci-oidc-trusted-publishing.md)) | No                                                           |
| Operator          | `minpm token create`                                                                                                  | Once, in the terminal                                        |

Loopback flow:

1. The CLI creates `code_verifier` (base64url of 32 random bytes), `code_challenge = base64url(SHA-256(code_verifier))`, and `state`.
2. The CLI opens a temporary server on an ephemeral port of `127.0.0.1` and opens `GET /-/web/authorize` in the browser.
   `redirect_uri` may only be of the form `http://127.0.0.1:<port>/` (path `/`, no query, fragment, or userinfo). `code_challenge_method` accepts only `S256`.
3. When the user logs in with Access, the Worker verifies the Access JWT and shows an approval page.
   The page shows the Access email, the permission and lifetime to be issued, the return address (port), and the device name the CLI sent.
4. On approval (`POST /-/web/authorize`), the Worker redirects **only a one-time code** to `redirect_uri?code=…&state=…`. On denial, it sends `error=access_denied`.
5. The CLI checks that `state` matches the value it sent, then sends `code`, `code_verifier`, and `redirect_uri` to `POST /-/auth/token` and receives the token.
6. The CLI writes the token it received into `~/.npmrc` under the registry-address key (`//host/path/:_authToken`) and sets the file mode to `0600`.

- The code is 256 random bits. D1 stores only a SHA-256 hash. It expires within 60 seconds and can be used once (it is deleted when consumed).
- The exchange succeeds only when `redirect_uri` matches the value from approval and `code_verifier` matches `code_challenge`. The failure reason is not distinguished: `invalid_grant`.
- The approval `POST` is accepted only when `Origin` equals the registry origin (CSRF). The approval page uses `frame-ancestors 'none'`, so it cannot be embedded in another site.
  The approval page's `Referrer-Policy` is `same-origin` (`no-referrer` makes the browser send `Origin: null` on the form POST).
- The `/-/auth/token` response and the approval page are `Cache-Control: no-store`.
- Device: the approval page shows the requested device info and the permission. The user code expires within 10 minutes. CLI polling has an interval limit.
- Writing Yarn Modern (`~/.yarnrc.yml`) is added when Yarn is verified in the M2 install matrix.
- A plaintext `~/.npmrc` is treated as the responsibility of user-device security. minpm is responsible only for the delivery path and for the token's lifetime, permission, and revocation.

### 4. Expiry is required

A token with no expiry is not created. Defaults and maximums live in `TOKEN_TTL_DAYS` in `registry-core/src/domain/limits.ts`, and the CLI and the web use the same rules.
An OIDC exchange token is measured in minutes, so it has a separate `OIDC_TOKEN_TTL_MS` ([ADR-07](ADR-07-ci-oidc-trusted-publishing.md) §5).
The numbers below are initial values and may be adjusted during implementation.

| Token                         | Default | Maximum                                                           |
| ----------------------------- | ------- | ----------------------------------------------------------------- |
| `read`                        | 90 days | 180 days                                                          |
| `publish`                     | 30 days | 90 days                                                           |
| `admin` (issued via CLI only) | 7 days  | 30 days                                                           |
| Token from an OIDC exchange   | 15 min  | 15 min (fixed, [ADR-07](ADR-07-ci-oidc-trusted-publishing.md) §5) |

- Each token records an issuing subject (`subject`: Access email, OIDC `sub`, or an operator CLI label) and an issuance path (`issued_via`).
  `issued_via` is `cli` (operator CLI), `web` (`minpm login` that went through the browser approval page), `device`, or `oidc`.
- Removing a person from the Access policy does not remove tokens they already hold. Revoke them all at once with `minpm token revoke --subject <email>`.
- Remaining lifetime is shown by `minpm token list`, the web page, and the `/-/whoami` response.
- Changing `TOKEN_PEPPER` invalidates every token. This is an emergency measure, not the routine rotation procedure.

### 5. Self-service issuance grants `read` only

A token a person who passed Access issues to themselves (`web`, `device`) is `read`, with no scope limit, at the `read` default lifetime.
The Access policy decides only "who may install packages and receive a token". It does not grant publish permission.
Publish uses a `publish` token an operator issued with the CLI, or a CI OIDC exchange.

Raising the ceiling later (for example allowing `publish` by group) stays compatible with tokens already issued. Opening it at the start and closing it later does not.
The rules that change the ceiling (groups, RBAC) are settled in a separate ADR.

### 6. Auth endpoints with no minpm token, and INV-4

The endpoints below accept a request with no minpm token. The route declaration sets `permission: null` together with `auth`.

| Path                                                | `auth`   | Credential accepted             | When implemented                                                  |
| --------------------------------------------------- | -------- | ------------------------------- | ----------------------------------------------------------------- |
| `GET /-/web/authorize`                              | `access` | Access JWT                      | #3 (`minpm login`)                                                |
| `POST /-/web/authorize`                             | `access` | Access JWT                      | #3 (`minpm login`)                                                |
| `POST /-/auth/token`                                | `flow`   | one-time code + `code_verifier` | #3 (`minpm login`)                                                |
| `POST /-/auth/device`                               | `flow`   | none (start a device session)   | `--device`                                                        |
| `POST /-/auth/device/token`                         | `flow`   | device code (polling)           | `--device`                                                        |
| `POST /-/npm/v1/oidc/token/exchange/package/{name}` | `oidc`   | CI OIDC JWT                     | OIDC exchange ([ADR-07](ADR-07-ci-oidc-trusted-publishing.md) §7) |

INV-4 ("do not read R2/D1 before authentication") has the following exceptions.

- These endpoints read and write **auth state** only (auth codes, device sessions, the OIDC trust policy, `tokens` issuance).
  They do not touch package data (R2, or packages, versions, and dist_tags in D1).
- The boundary is enforced by types. A handler for a route that sets `auth` receives `FlowContext` (`flow`) or `AccessContext` (`access`, including the verified Access identity),
  not `RequestContext` (package ports and `env`). It has only `AuthStore` and the pepper (`AuthDeps`), and no bindings (`env`).
  The gate (`routing/define.ts`) does not call the package-data adapter factory (`makeContext`) for these routes. `auth-flow.test.ts` checks this.
- An `auth: "access"` route does not read auth state until Access JWT verification succeeds. Verification failure and missing configuration are fail-closed (403).
- An `auth: "flow"` route gets a Workers Rate Limiting binding (`AUTH_RATE_LIMIT`, keyed by client IP and route name).
  If the binding is absent, it is fail-closed (503). `/-/web/*` is already blocked by Access in front, so it gets no rate limit.

### 7. Deploy requirements

- `workers_dev: false` and `preview_urls: false` are **required**, not recommended. Otherwise an address that does not go through Access exists.
  The Worker's direct Access JWT verification blocks that a second time.
- The Access application is created only for the `/-/web/*` path under `REGISTRY_URL`. It cannot be created from `wrangler.jsonc`, so the deploy doc gives a manual procedure, and later `minpm deploy` takes it over.
- The contract with deployment projects grows.

  | Name                 | Kind                  | Value                                                      |
  | -------------------- | --------------------- | ---------------------------------------------------------- |
  | `ACCESS_TEAM_DOMAIN` | var                   | `<team>.cloudflareaccess.com`. If empty, `/-/web/*` is 403 |
  | `ACCESS_AUD`         | var                   | AUD tag of the Access application                          |
  | `AUTH_RATE_LIMIT`    | Rate Limiting binding | Per-IP request limit for auth endpoints                    |

- The OIDC trust policy lives in D1 and is managed with the CLI (`minpm trust ...`). The policy model is [ADR-07](ADR-07-ci-oidc-trusted-publishing.md) §4.

### 8. Logs

Do not log an Authorization header, a token, a code, a `code_verifier`, a device code, an Access JWT, or an OIDC JWT.
When referring to a token, use `public_id` only.

## Not decided

- **Rules that raise the self-service issuance ceiling.** Whether to grant `publish` by Access group, per-scope and per-package permissions, and whether to introduce users and groups (RBAC). Settle this in a separate ADR.
- Whether to offer a copy-the-token fallback on the web. We do not build one now. If we find an environment where `minpm login` cannot run, decide it together with `--device`.

## Consequences

- The operator sets "who may use packages and receive a token" in one place, with the Access policy. The operator does not issue individual `read` tokens.
- The package-manager side does not change. All four managers use only the Bearer token in `.npmrc`.
- An ordinary user also runs the CLI once for `minpm login` (once `@minpm/cli` is public on npm, `npx` is enough). The assumption that only operators need to know about minpm is weakened by that much.
- Routes with no auth grow from `/-/ping` alone to several. The boundary in §6 (`FlowContext` and `AccessContext`, rate limit) upholds INV-4 in their place.
- D1 schema: migration 0002 adds `public_id`, `subject`, and `issued_via` to `tokens` and makes `expires_at` NOT NULL.
  Migration 0003 creates `auth_codes`. The device-session table is added together with that feature. The OIDC trust policy and the `jti` table are created by migration 0004 ([ADR-07](ADR-07-ci-oidc-trusted-publishing.md)).
  Migration 0004 also replaces `tokens.scopes_json` with `permission` and `package_access` columns and the `token_grants` table (ADR-07 §5).

## Implementation order

1. ~~Token format, hash, and expiry policy, the `AuthStore` port, and the D1 migration~~ (M1)
2. ~~Bearer token auth, `minpm token create/list/revoke`~~ (M1)
3. Access JWT verification, `/-/web/authorize`, `/-/auth/token`, `minpm login` (loopback + PKCE)
4. `minpm login --device`
5. OIDC exchange and the trust policy ([ADR-07](ADR-07-ci-oidc-trusted-publishing.md))
6. The Access setup procedure in the deploy doc, and the e2e install matrix

# minpm

**Self-hosted private npm registry built for Cloudflare Workers, R2, and D1.**

minpm is an open-source, serverless, npm-compatible private package registry that deploys directly into your own Cloudflare account. Built around **Bring Your Own Cloud (BYOC)** and **Bring Your Own Storage (BYOS)**, it stores package tarballs in Cloudflare R2, package metadata and hashed tokens in Cloudflare D1, and serves the standard npm registry protocol from a Hono-powered Cloudflare Worker — with no long-lived servers to operate and full ownership of your data and costs.

> Status: 0.1 (M1 Private Core). Before 1.0, a minor version may include an incompatible change.

## Why minpm?

- **Serverless & zero-server ops**: Runs on Cloudflare Workers, R2 (tarball blobs), and D1 (SQL metadata) with no VMs, containers, or external databases to manage.
- **Full data & cost ownership (BYOC + BYOS)**: Deploy to your own Cloudflare account using your own custom domain or subpath (`REGISTRY_URL`), keeping private packages out of third-party hosted registries.
- **Standard npm protocol**: Uses standard npm registry URLs and package name rules (`validate-npm-package-name`) with scoped private packages, immutable versions, and fail-closed authentication.
- **Modern authentication built in**: Supports scoped Bearer tokens (`read` / `publish` / `admin`), browser-based self-service developer login via **Cloudflare Access SSO + PKCE** (`minpm login`), and tokenless CI publishing via **GitHub Actions OIDC (npm trusted publishing)**.
- **Clean layered architecture**: Storage-agnostic core (`@minpm/registry-core`) separated from Cloudflare R2 and D1 adapters behind explicit port contracts (`@minpm/storage-ports`).

## Status

What works now

- `npm publish` and `npm install` (scoped private packages, transitive dependencies, `npm publish --tag`)
- Bearer token auth, with `read` / `publish` / `admin` permissions and scope limits
- Operator token management: `minpm token create | list | revoke`
- Self-service login: `minpm login` (Cloudflare Access + PKCE, a `read` token)
- CI publish: npm trusted publishing (GitHub Actions OIDC), `minpm trust add | list | remove`

What does not work yet

- `npm dist-tag add | rm | ls` returns 501 (M2).
- pnpm, Yarn Modern, and Bun are not verified (M2). Only npm is verified today.
- `minpm deploy`, `doctor`, `reconcile`, and `backup` exist as commands and are not implemented (M3). Deploy with wrangler.
- There is no public package proxy (an npmjs stand-in) and no unpublish.

The detailed scope is in the [deploy doc](docs/operations/deploy.md#not-done-in-m1). Milestones and open decisions are in [docs/README.md](docs/README.md).

The `§` and `INV-n` markers in code comments refer to sections and invariants in the design document _Universal Package Registry Architecture Spec v0.2_.
That document is not in this repository yet. What was decided after the spec is in [docs/README.md](docs/README.md) and [docs/adr](docs/adr/).

## Layout

```
apps/
  worker/           npm-compatible HTTP routing (Cloudflare Worker)
  cli/              token / login / trust (deploy / backup / doctor / reconcile are planned)
packages/
  registry-core/    publish / resolve / dist-tag / policy (storage-independent)
  storage-ports/    BlobStore / MetadataStore contracts
  storage-r2/       R2 binding adapter
  metadata-d1/      D1 adapter and migrations
  protocol-tests/   request and response fixtures from real clients
tests/
  e2e/              npm / pnpm / Yarn Modern / Bun install matrix
  fault-injection/  STAGING, and R2/D1 commit failure and recovery
examples/
  deployment/       minimal shape of a separate project that installs and deploys @minpm/worker
docs/
  adr/              decision records (token issuance, CI OIDC exchange)
  operations/       deploy / ci-publishing / backup / restore / upgrade / release
```

Dependency direction: `apps → registry-core → storage-ports ← storage-r2, metadata-d1`. Concrete adapters are composed only in `apps/worker`.
Layers and rules are in [docs/architecture.md](docs/architecture.md).

## Development

Node 24 and Bun 1.4 are required. Bun installs packages and runs scripts. wrangler, vitest, and the rest run on Node.

```sh
bun install
cp apps/worker/.dev.vars.example apps/worker/.dev.vars
bun run --filter @minpm/worker db:migrate:local   # apply migrations to local D1
bun run dev                                       # wrangler dev
npm ping --registry http://localhost:8787/
```

| Command                           | What it does                                         |
| --------------------------------- | ---------------------------------------------------- |
| `bun run check`                   | lint + typecheck + deps + knip + test                |
| `bun run deps` / `bun run knip`   | layer dependency rules / unused files, exports, deps |
| `bun run lint` / `bun run format` | Biome check / auto-fix                               |
| `bun run typecheck`               | `tsc` for every package                              |
| `bun run test`                    | Vitest for every package (worker runs on Miniflare)  |
| `bun run build`                   | CLI bundle (`apps/cli/dist`)                         |

## Deploy

A production deploy happens in a separate project, without editing this repository. Install `@minpm/worker` from npm and
deploy with your own `wrangler.jsonc` (address, R2 and D1 bindings, cron). The Worker code is one line.

```ts
// src/index.ts
export { default } from "@minpm/worker";
```

The minimal example is [examples/deployment](examples/deployment/). The procedure and the binding contract (`BLOBS`, `DB`, `REGISTRY_URL`, `TOKEN_PEPPER`,
`ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `AUTH_RATE_LIMIT`) are in the [deploy doc](docs/operations/deploy.md).
`apps/worker/wrangler.jsonc` is for local development and trials.
`@minpm/*` packages are not on public npm yet ([release doc](docs/operations/release.md)).

## Registry address and rules

The operator chooses the registry address. Put the host (and a subpath, if needed) in `REGISTRY_URL` in the deployment project's `wrangler.jsonc`.
Paths inside the registry, and package names, follow the npm registry standard as-is.

- Package name: `@organization/package-name` (npm name rules, `validate-npm-package-name`)
- Tarball: `<REGISTRY_URL>@organization/package-name/-/package-name-1.0.0.tgz`

Details are in [docs/README.md](docs/README.md#url-rules-follow-the-npm-registry-standard) and the [deploy doc](docs/operations/deploy.md).

## Client setup

Verified with npm. pnpm, Bun, and Yarn Modern setup is verified in M2.

```ini
# .npmrc — npm, pnpm, Bun
@acme:registry=https://registry.example.com/
//registry.example.com/:_authToken=${REGISTRY_TOKEN}
```

```yaml
# .yarnrc.yml — Yarn Modern
npmScopes:
  acme:
    npmRegistryServer: "https://registry.example.com"
    npmPublishRegistry: "https://registry.example.com"
    npmAuthToken: "${REGISTRY_TOKEN}"
```

Do not commit a token to the repository. There is no `npm login` web flow. A token comes from one of three places.

- An operator issues one with `minpm token create` ([deploy doc](docs/operations/deploy.md#issuing-the-first-admin-token)).
- A user receives a `read` token directly with `minpm login` ([deploy doc](docs/operations/deploy.md#self-service-login-minpm-login)).
- GitHub Actions publishes with trusted publishing and no stored token ([Publishing from CI](docs/operations/ci-publishing.md)).

## FAQ

### How does minpm compare to Verdaccio, GitHub Packages, or Artifactory?

- **vs. Verdaccio**: Verdaccio runs as a stateful Node.js server you host and maintain yourself. minpm is serverless by design, running directly on Cloudflare Workers with R2 for tarball storage and D1 for metadata.
- **vs. GitHub Packages / Artifactory**: Managed SaaS registries store your private packages on vendor infrastructure and tie pricing or access policies to that platform. minpm is BYOC + BYOS: everything runs inside your own Cloudflare account with Cloudflare Access SSO and GitHub Actions OIDC.

### What Cloudflare resources are required?

One Cloudflare Worker, one private R2 bucket (`BLOBS`), one D1 database (`DB`), a Workers Rate Limiting binding (`AUTH_RATE_LIMIT`), and a `TOKEN_PEPPER` secret. Cloudflare Access (`ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`) is optional and only needed if you enable `minpm login` self-service SSO.

### Which package managers are supported?

In v0.1 (M1), `npm` is verified end to end for publishing and installing scoped private packages, transitive dependencies, and `--tag`. Full compatibility verification for `pnpm`, Yarn Modern, and `Bun` is planned for M2.

### How does authentication work for developers and CI?

All package endpoints fail closed before touching R2 or D1. Tokens use the `minpm_<id>_<secret>` format and are stored only as HMAC-SHA256 hashes in D1. Developers can obtain short-lived or expiring `read` tokens via `minpm login` (Cloudflare Access + PKCE), operators manage tokens with `minpm token`, and GitHub Actions workflows publish without static secrets via OIDC trusted publishing (`minpm trust`).

### Can minpm proxy public packages from npmjs.org?

Not yet. v0.1 focuses on private scoped packages only; upstream public package proxying and caching are planned for P1.

## Contributing

Development setup, checks, and commit rules are in [CONTRIBUTING.md](CONTRIBUTING.md).

## Security

Do not report a vulnerability in a public issue. Follow the process in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © Telicity

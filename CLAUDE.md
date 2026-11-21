# minpm

Self-hosted npm-compatible private registry, deployed to a user-owned Cloudflare account (Worker + R2 + D1).
Design baseline: _Universal Package Registry Architecture Spec v0.2_. The `§`, `INV-n`, `ADR-n`, and `M0~M3` markers in code comments refer to that spec.
Decisions made after the spec, open decisions, and milestones are in `docs/README.md` and take precedence over the spec text.

## Commands

- The package manager is Bun. Bun only installs and runs scripts. wrangler, vitest, and tsc run on Node (`.node-version`).
- `bun run check` — lint + typecheck + deps + knip + test (the pre-commit bar)
- `bun run deps` — layer dependency rules (dependency-cruiser). If `modules cruised` in the output is 0, it failed to read the sources.
- `bun run knip` — unused files, exports, and dependencies
- `bun run format` — Biome auto-fix
- `bun run --filter @minpm/worker dev` / `db:migrate:local` / `cf-typegen`
- After changing bindings in `wrangler.jsonc`, regenerate `worker-configuration.d.ts` with `bun run --filter @minpm/worker cf-typegen`.
  Declare new secrets in `secrets.required` in `wrangler.jsonc`. That keeps the generated `Env` type the same whether or not `.dev.vars` exists.

## Commits

- Write Conventional Commits in English. The lefthook commit-msg hook installed by `bun install` checks them with commitlint.
- Scope is only a workspace package name (`worker`, `cli`, `registry-core`, `storage-ports`, `storage-r2`, `metadata-d1`,
  `protocol-tests`, `e2e`, `fault-injection`) or `deps` or `release`. Omit the scope for a repo-wide change.
- When a change touches several packages, split it into per-package commits when practical.

## Structure rules

- Dependency direction: `apps → registry-core(usecases → domain) → storage-ports ← storage-r2, metadata-d1`. Concrete adapters are composed only in `apps/worker/src/deps.ts`.
  Layers and rules are in `docs/architecture.md`. The mechanical check is `.dependency-cruiser.cjs` (`bun run deps`). Add the rules before adding a new layer or package.
- `registry-core` splits into `domain/` (pure rules that do not know about storage) and `usecases/` (behavior built from domain + ports). From outside the package, import only the `index.ts` public API.
- Parsing, validation, and path generation for package names happen only in `registry-core/src/domain` (`parsePackageName`, `splitPackagePath`, `tarballPath`, `isInScope`).
  Outer layers such as the worker do not interpret name shapes (`@`, `/`, `-`) themselves. `PackageName` is a brand type and cannot be constructed from a literal.
- Internal packages export TypeScript source with no build step (`exports: ./src/index.ts`). Bundling is done by wrangler (esbuild) and tsdown (the CLI).
  External deployment projects (`examples/deployment`) also bundle this source, as received from npm, with wrangler. So `@minpm/worker` and
  its runtime dependency packages restrict `files` to `src` (metadata-d1 also includes `migrations`). When adding a runtime dependency package, set `files` too.
- The `@minpm/worker` default export (`fetch`, `scheduled`) and the binding names (`BLOBS`, `DB`, `REGISTRY_URL`, `TOKEN_PEPPER`,
  `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `AUTH_RATE_LIMIT`) are
  a contract with external deployment projects (`docs/operations/deploy.md`). If you change them, update `examples/deployment/wrangler.jsonc` and the deploy doc together.
- `registry-core` and `storage-ports` are runtime-neutral (`lib: WebWorker`). Do not use Node-only or Workers-only APIs.
- Imports keep the `.ts` extension.
- Shared dependency versions are managed in the root `package.json` `workspaces.catalog`. Each package references them with `catalog:`.
- Installs use the isolated linker (`bunfig.toml`), so a package can import only dependencies declared in its own `package.json`.
- Dependencies that need an install script go in the root `package.json` `trustedDependencies` (check with `bun pm untrusted`).

## Invariants to keep

- INV-4: do not read R2/D1 before authentication. Every route must declare `permission` in `apps/worker/src/routes/index.ts` (omitting it is a compile error),
  and `serve()` in `routing/define.ts` does not build the handler or `deps` until authentication succeeds. The auth gate is fail-closed.
  Auth endpoints that accept a request with no token (`minpm login` and similar) declare `permission: null` together with `auth` (`flow` / `access`).
  Those handlers receive only `AuthDeps`, with no package ports (ADR-06 §6). For `access`, the gate verifies the Access JWT first. For `flow`, the gate applies the rate limit first.
- The worker uses Hono. Before routing, `toRoutingPath()` in `routing/path.ts` decodes the encoded original pathname exactly once per segment,
  joins the package name into one segment, and passes that canonical path to Hono through the `getPath` option. Do not let Hono decode and route the original path itself.
  If routing changes, `test/routing.differential.test.ts` (oracle: `test/support/legacy-router.ts`) must pass.
- URL and name rules follow the npm registry standard. Do not invent local rules.
  - Paths match registry.npmjs.org. A tarball is `/@scope/name/-/name-<version>.tgz` and is built only by `tarballUrl()`.
  - The operator sets the registry address with `REGISTRY_URL` (a subpath is allowed). Public URLs are built from `ctx.registryUrl`.
  - Package names are validated with `parsePackageName()` (validate-npm-package-name). Publish uses the new-package rules. Reads use the old-package rules.
- Private responses use `Cache-Control: private, no-store`. Do not log Authorization or tokens.
- Versions are immutable. Only dist-tags change. Only AVAILABLE versions are visible to reads.
- When the D1 schema changes, add a new migration and bump `SCHEMA_VERSION` and `settings.schema_version` together.

## Tests

- Worker tests run on Miniflare through `@cloudflare/vitest-plugin` (formerly vitest-pool-workers). `test/apply-migrations.ts` applies D1 migrations.
- D1 state is shared across tests, so each test sets up and cleans up the data it needs.
- Spec scenarios that are not implemented yet stay as `it.todo`. Turn them into real tests as they are implemented.

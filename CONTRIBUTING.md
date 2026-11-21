# Contributing

Issues and PRs are welcome. Do not file a security vulnerability as an issue. Follow [SECURITY.md](SECURITY.md).

## Before you start

- A bug fix or a doc fix can go straight to a PR.
- For a new feature, or a change to routes, bindings, or the D1 schema, open an issue first and agree on direction.
  Milestones and open decisions are in [docs/README.md](docs/README.md). Large decisions are recorded as ADRs in [docs/adr](docs/adr/).
- minpm follows the npm registry standard. A change that adds a local rule for paths, names, or response shapes is not accepted.

## Development environment

Node 24 (`.node-version`) and Bun 1.4 (`packageManager` in `package.json`) are required.
Bun only installs and runs scripts. wrangler, vitest, and tsc run on Node. A Cloudflare account is not required.

```sh
bun install
cp apps/worker/.dev.vars.example apps/worker/.dev.vars
bun run --filter @minpm/worker db:migrate:local
bun run dev
```

The procedure for issuing a token locally and trying publish and install is in the [deploy doc](docs/operations/deploy.md#local-rehearsal).

## Checks

`bun run check` must pass before you open a PR. CI runs the same checks.

| Command             | What it does                                                                     |
| ------------------- | -------------------------------------------------------------------------------- |
| `bun run check`     | Runs everything below                                                            |
| `bun run lint`      | Biome check. Auto-fix with `bun run format`                                      |
| `bun run typecheck` | `tsc` for every package                                                          |
| `bun run deps`      | Layer dependency rules (dependency-cruiser). `modules cruised` of 0 is a bad run |
| `bun run knip`      | Unused files, exports, and dependencies                                          |
| `bun run test`      | Vitest for every package. Worker tests run on Miniflare. e2e runs real `npm`     |

- e2e uses the system `npm` and a local `wrangler dev`. Set `MINPM_E2E=0` to skip it.
- Worker tests share D1 state. Each test sets up and cleans up the data it needs.
- Scenarios that are not implemented yet remain `it.todo`. Turn them into real tests when you implement them.

## Code rules

Structure and rationale are in [docs/architecture.md](docs/architecture.md). Only the rules people hit often are listed here.

- Dependency direction is `apps → registry-core(usecases → domain) → storage-ports ← storage-r2, metadata-d1`.
  Concrete adapters are composed only in `apps/worker/src/deps.ts`. When adding a new layer or package, add the rule to `.dependency-cruiser.cjs` first.
- Parsing, validation, and path generation for package names happen only in `registry-core/src/domain`. Outer layers do not interpret name shapes such as `@`, `/`, and `-` themselves.
- `registry-core` and `storage-ports` are runtime-neutral. Do not use Node-only or Workers-only APIs.
- Imports keep the `.ts` extension.
- Shared dependency versions live in the root `package.json` `workspaces.catalog`. Each package references them with `catalog:`.
- Every route declares `permission` in `apps/worker/src/routes/index.ts`. Do not read R2/D1 before authentication succeeds.
- If routing changes, `apps/worker/test/routing.differential.test.ts` must pass.
- Send private responses with `Cache-Control: private, no-store`. Do not log Authorization headers or tokens.
- Do not change a published version. Only dist-tags change.
- When the D1 schema changes, add a new migration file and bump `SCHEMA_VERSION` and `settings.schema_version` together. Do not edit an existing migration.
- Binding names and the `@minpm/worker` default export are a contract with deployment projects.
  If you change them, update `examples/deployment/wrangler.jsonc` and the [deploy doc](docs/operations/deploy.md) together.

## Commits

Write commit messages in English using [Conventional Commits](https://www.conventionalcommits.org/).
`bun install` installs the lefthook commit-msg hook, and commitlint checks the message.

```
feat(worker): add tarball streaming with range support
fix(registry-core): reject tarball filenames for other packages
docs: describe REGISTRY_URL in the deploy guide
```

- Scope is only a workspace package name (`worker`, `cli`, `registry-core`, `storage-ports`, `storage-r2`, `metadata-d1`,
  `protocol-tests`, `e2e`, `fault-injection`) or `deps` or `release`. The allow-list is in `commitlint.config.ts`.
- Omit the scope for a repo-wide change.
- When a change touches several packages, split it into per-package commits when practical.

## changeset

Include a changeset in any PR that changes the behavior of an `@minpm/*` package. Docs-only, tests-only, and internal-refactor-only changes do not need one.

```sh
bun run changeset
```

Before 1.0, record an incompatible change as `minor`. Maintainers bump versions and publish ([release doc](docs/operations/release.md)).

## PR

- One PR covers one change.
- If behavior changes, update the tests and the related docs (`docs/`, `README.md`) in the same PR.
- Do not put a real token, hostname, or internal package name in a test fixture or a log example.

## License

Contributions are distributed under the same [MIT license](LICENSE) as this repository.

# Release

Procedure for bumping `@minpm/*` package versions and publishing them to a registry.

## What is published

| Package                | Contents                                                   |
| ---------------------- | ---------------------------------------------------------- |
| `@minpm/storage-ports` | Storage port contracts                                     |
| `@minpm/registry-core` | publish, resolve, and auth logic                           |
| `@minpm/storage-r2`    | R2 adapter                                                 |
| `@minpm/metadata-d1`   | D1 adapter and migrations                                  |
| `@minpm/worker`        | Worker handler. Deployment projects depend on it           |
| `@minpm/cli`           | Operator CLI and `minpm login` (only `dist/` is published) |

- The six packages are a changesets `fixed` group, so they are **always the same version**. Deployment projects pin `@minpm/worker` and `@minpm/metadata-d1` to the same version.
- `@minpm/protocol-tests` and `tests/*` are private, so they are not published.
- Packages other than the CLI are published as unbuilt TypeScript source. The deployment project's wrangler bundles them.

## Where it is published

`scripts/publish.ts` does not contain a registry address. The npm config of the environment that runs it decides.

- The repository is private today, so we do not publish to public npm (`registry.npmjs.org`).
- Publish to a private registry the operator runs with minpm. `@minpm/*` is unbuilt source, so publishing it to public npm would make the source public.
- Publishing to public npm is decided when the repository is made public. At that point, add `--access public` and trusted publishing (GitHub Actions OIDC).

When publishing to a private registry, send the `@minpm` scope to that registry and provide a publish token.
Issue the token with `minpm token create --permission publish --scope @minpm`.

```ini
# ~/.npmrc or the shell environment. Do not commit it to the repository
@minpm:registry=https://npm.example.com/
//npm.example.com/:_authToken=${MINPM_PUBLISH_TOKEN}
```

## Bumping the version

1. Include a file created with `bun run changeset` in any PR that changes package behavior. Before 1.0, record an incompatible change as `minor`.
2. At release time, on main, run `bun run version-packages`. It bumps versions, deletes changeset files, and updates `bun.lock`.
3. Land that result on main as a `chore(release): version packages` PR.

## Publishing

Do this from main after the version PR has merged, so the published version does not drift from the version on main.

```sh
git switch main && git pull
bun install --frozen-lockfile
bun run release --dry-run         # check tarball contents and order
bun run release
```

What `scripts/publish.ts` does:

- Builds the CLI.
- For each package, builds a tarball with `bun pm pack`. Bun rewrites `workspace:` and `catalog:` to real versions.
  `changeset publish` calls `npm publish` as-is and cannot do this rewrite, so we do not use it.
- Stops if a tarball still contains `workspace:` or `catalog:`.
- Publishes with `npm publish <tarball>` in dependency order. A version that already exists on that registry is skipped, so it is safe to run again.

Versions are immutable. The same number cannot be published again, so if a publish was wrong, publish a new version.

# Upgrade (spec §8.2)

- The D1 schema moves forward through the numbered migrations in `packages/metadata-d1/migrations/`.
  wrangler records applied history in the `d1_migrations` table. The current version is recorded in `settings.schema_version`.
- `SCHEMA_VERSION` in the code (`@minpm/metadata-d1`) must always match the latest migration. A test checks this.
- A destructive migration requires a backup-required marker and a separate approval.

## Bumping the version in a deployment project

Bump `@minpm/worker` and `@minpm/metadata-d1` in the [deployment project](deploy.md#deployment-project) to the same new version,
apply migrations first, then deploy. Migrations are read from the installed `node_modules/@minpm/metadata-d1/migrations`.

```sh
bun add --exact @minpm/worker@<version> @minpm/metadata-d1@<version>
bunx wrangler d1 migrations apply DB --remote
bunx wrangler deploy
```

A Worker that was trial-deployed from this repository's `apps/worker` runs the same two commands (`bun run wrangler ...`) from `apps/worker`.

## Per-migration notes

### 0004 (`SCHEMA_VERSION` 4): token permission storage changes — destructive

[ADR-07](../adr/ADR-07-ci-oidc-trusted-publishing.md) §5. Recreates `tokens` and moves `scopes_json` to `permission` and `package_access` columns plus
the `token_grants` table. Also creates the trust-policy table (`trusted_publishers`) and the OIDC `jti` table (`oidc_jtis`).

- **Back up D1 before applying** ([Backup](backup.md)).
- Existing tokens keep working. Permission and scope limits are converted and moved.
  A corrupt `scopes_json` row that the previous code also could not read is moved to a revoked token that allows nothing (`revoked` in `minpm token list`).
- After the migration is applied and before the new Worker is deployed, the previous Worker cannot read tokens and returns 500 for requests that need auth
  (access does not widen; it closes). Run the two commands back to back to keep this window short.
- To roll back, restore D1 from the backup and deploy the previous Worker. Tokens issued after 0004, and trust policies, are not in the restored copy.

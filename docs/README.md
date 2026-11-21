# Docs

## Decision status (spec §1.4)

| ID     | Decision                                                                              | Status                                |
| ------ | ------------------------------------------------------------------------------------- | ------------------------------------- |
| ADR-01 | User-owned Cloudflare Worker + R2 + D1                                                | Accepted                              |
| ADR-02 | R2 as the tarball source of record, D1 as the source of truth for mutable state       | Accepted                              |
| ADR-03 | Private scoped packages first; public package fallback is P1                          | Accepted                              |
| ADR-04 | Existing native cache integration and Local Agent                                     | Deferred                              |
| ADR-05 | Alternative object storage such as AWS S3 and MinIO                                   | Only the adapter boundary is designed |
| ADR-06 | [Token model and issuance paths](adr/ADR-06-token-issuance.md)                        | Accepted                              |
| ADR-07 | [CI OIDC exchange (npm trusted publishing)](adr/ADR-07-ci-oidc-trusted-publishing.md) | Accepted                              |

## Milestones (spec §11.1)

| Milestone           | Scope                                             | Ship bar                                          |
| ------------------- | ------------------------------------------------- | ------------------------------------------------- |
| M0 Protocol spike   | Verify npm publish payload, packument, and R2 cap | Publish 8 MiB successfully to a real Worker       |
| M1 Private Core     | D1 model, R2, auth, publish/read                  | Standard npm publish + install succeeds           |
| M2 Compatibility    | pnpm/Yarn/Bun, tags, lockfiles                    | The 4-client install matrix passes                |
| M3 Ops              | CLI, backup, reconcile, limits                    | Redeploy and restore verified on a new account    |
| P1 Public Proxy     | scope routing, upstream cache                     | Block private fallback + cost ceiling             |
| P2 Storage adapters | S3/MinIO BlobStore                                | Decide after contract and real-environment checks |

## Settled decisions

Items settled after the spec. Where this differs from the spec text, this wins.

### URL rules: follow the npm registry standard

- **The operator chooses the registry address.** This is self-hosted, so set the host and any subpath with `REGISTRY_URL` in the deployment project's `wrangler.jsonc`
  (for example `https://npm.example.com/`, `https://example.com/npm/`). If it is empty, the request origin is used.
- **Paths inside the registry match registry.npmjs.org.**

  | Use       | Path                                                                 |
  | --------- | -------------------------------------------------------------------- |
  | packument | `/@scope%2fname` (client default); `/@scope/name` is also accepted   |
  | version   | `/@scope/name/1.0.0`                                                 |
  | tarball   | `/@scope/name/-/name-1.0.0.tgz` (unscoped: `/name/-/name-1.0.0.tgz`) |
  | dist-tag  | `/-/package/@scope%2fname/dist-tags[/tag]`                           |

- A packument's `dist.tarball` is built on every read as `REGISTRY_URL` plus the tarball path above. The value the client sent is not stored.
- Use the npm standard form instead of the spec §3.1 example (`/@acme%2Fui/-/ui-1.0.0.tgz`). The router accepts both forms for compatibility.

### Package names: follow npm name rules

- Use the official npm validator [`validate-npm-package-name`](https://github.com/npm/validate-npm-package-name) as-is.
- Publish applies the new-package rules (`validForNewPackages`). Reads apply the old-package rules (`validForOldPackages`).
- The default name shape is `@organization/package-name`. Which scope may publish is not a name rule. Policy decides that (§7.1).

## Open decisions

Items the spec left unset, or that conflict with each other. When one is decided, delete it from this table and reflect it in the code and the spec.

| Item                          | Current state                                                                                                                                                                                                                                 |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Republish of a FAILED version | `UNIQUE(package_id, version)` means a leftover FAILED row cannot reserve the same version again. Decide whether reuse (updating the row) is allowed.                                                                                          |
| 8 MiB publish cap             | Revisit after the M0 benchmark (§11.2).                                                                                                                                                                                                       |
| Unpublish                     | Unsupported in v0.1. Immutable versions (§11.2).                                                                                                                                                                                              |
| Per-user permission limits    | Rules that raise the self-service issuance ceiling (Access groups, per-scope and per-package permissions, RBAC). Settle them in a separate ADR. Until then, self-service issuance is `read` only ([ADR-06](adr/ADR-06-token-issuance.md) §5). |

## Structure

- [Architecture](architecture.md) — layers, who owns package-name parsing, dependency rules (dependency-cruiser), and knip

## Operations

- [Deploy](operations/deploy.md) — separate deployment project, binding contract, first deploy
- [Publishing from CI](operations/ci-publishing.md) — npm trusted publishing (GitHub Actions OIDC) and `minpm trust`
- [Backup](operations/backup.md)
- [Restore and transfer](operations/restore.md)
- [Upgrade](operations/upgrade.md)
- [Release](operations/release.md) — `@minpm/*` versions and the publish procedure

# Changesets

Manages versions of the published packages (`@minpm/storage-ports`, `registry-core`, `storage-r2`, `metadata-d1`, `worker`, `cli`).
The six packages are a `fixed` group, so they always bump together to the same version. Deployment projects pin `@minpm/worker` and `@minpm/metadata-d1` to the same version.

- Include a file created with `bun run changeset` in any PR that changes package behavior.
- The procedure is in the [release doc](../docs/operations/release.md).

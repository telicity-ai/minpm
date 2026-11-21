# Backup (spec §8.2)

> Draft. When `minpm backup export` is implemented (M3), replace this with the real procedure.

- The backup covers a D1 metadata dump and the R2 objects at `blobs/sha512/*.tgz`.
- An export is `exports/<snapshot-id>/metadata.jsonl` (optional) plus a blob list (§3.1).
- Removing the product does not automatically delete user data. R2/D1 are deleted only by a separate explicit action.

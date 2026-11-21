# Restore and transfer (spec §8.2)

> Draft. When `minpm backup import` is implemented (M3), replace this with the real procedure.

1. Deploy the registry to the target Cloudflare account ([Deploy](deploy.md)). To keep using existing tokens, set the original `TOKEN_PEPPER`.
2. Import the export's blobs and the D1 dump.
3. Verify each version by comparing `integrity` with the blob contents.
4. `dist.tarball` URLs in metadata are generated from the request hostname, so they change automatically to the new domain.

## Lockfile caveat

Tarball URLs already recorded in lockfiles do not change automatically. Keep the hostname, or update the lockfiles.

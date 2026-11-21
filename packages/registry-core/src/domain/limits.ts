/**
 * Initial tarball size limit. A design value, not Cloudflare's official maximum;
 * revisit after the M0 memory and CPU benchmark (§4.3, §11.2).
 */
export const MAX_TARBALL_BYTES = 8 * 1024 * 1024;

/**
 * Limit for an `npm publish` PUT body. The tarball is included as base64 (4/3) plus the manifest and readme.
 * Checked via Content-Length and the streamed length before the body is read (§4.3, §10.2).
 */
export const MAX_PUBLISH_BODY_BYTES = Math.ceil((MAX_TARBALL_BYTES * 4) / 3) + 1024 * 1024;

/** Maximum nesting depth of a publish body JSON (§10.2). */
export const MAX_JSON_DEPTH = 32;

/** Lease duration for a STAGING reservation. When it expires, reconcile recovers it or marks it FAILED (§5.2). */
export const STAGING_LEASE_MS = 15 * 60 * 1000;

/** Token lifetime (ADR-06 §4, initial values). Tokens without an expiry are not created. admin is issued only via the CLI. */
export const TOKEN_TTL_DAYS = {
  read: { default: 90, max: 180 },
  publish: { default: 30, max: 90 },
  admin: { default: 7, max: 30 },
} as const;

/** Lifetime of a `minpm login` one-time code (ADR-06 §3). Kept short because the CLI exchanges it immediately after approval. */
export const AUTH_CODE_TTL_MS = 60 * 1000;

/** Lifetime of a token received from a CI OIDC exchange (ADR-07 §5). Fixed because the client does not request a lifetime. */
export const OIDC_TOKEN_TTL_MS = 15 * 60 * 1000;

/** How long expired OIDC exchange token rows are kept for audit before deletion (ADR-07 §9, initial value). */
export const OIDC_TOKEN_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

/** Number of trust policies allowed on one package (ADR-07 §4). Same as npmjs.com. */
export const MAX_TRUSTED_PUBLISHERS_PER_PACKAGE = 10;

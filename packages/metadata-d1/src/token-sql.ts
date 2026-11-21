import type { TokenIssuedVia, TokenPermission, TokenRecord } from "@minpm/storage-ports";
import { epochMs, nullableText, oneOf, stringList, text } from "./sql-literal.ts";

/**
 * Builds SQL the operator CLI (`minpm token ...`) runs with `wrangler d1 execute` (docs/plan/m1.md).
 *
 * Import this file only as `@minpm/metadata-d1/token-sql`. Pure string functions with no D1 types or Workers APIs,
 * so the CLI (Node) can take them. `tokens` and `token_grants` column definitions follow migrations/0004.
 * D1AuthStore must read rows written by this SQL as the same TokenRecord (authStoreContract).
 * Token plaintext never enters these functions. Only the hash is used. Value interpolation follows `sql-literal.ts`.
 */

const ISSUED_VIA: readonly TokenIssuedVia[] = ["cli", "web", "device", "oidc"];
const PERMISSIONS: readonly TokenPermission[] = ["read", "publish", "admin"];
const TOKEN_HASH = /^[0-9a-f]{64}$/;

/**
 * SQL that inserts one token row and its grants. One statement per line.
 *
 * `grants === null` is one statement with `package_access = 'all'` (unrestricted). Otherwise the token is inserted as `'listed'`
 * and grants are inserted in the next statement. If the second statement fails, the token only allows less, never more (fail-closed).
 * Both lists empty means a token that allows no packages.
 */
export function insertTokenSql(record: TokenRecord): string {
  const hash = record.tokenHash;
  if (typeof hash !== "string" || !TOKEN_HASH.test(hash)) {
    throw new Error("tokenHash must be 64 lowercase hex characters");
  }
  const grants = record.grants;
  if (grants !== null && typeof grants !== "object") {
    throw new Error("grants must be null or { scopes, packages }");
  }
  const entries =
    grants === null
      ? []
      : [
          ...new Set(stringList("grants.scopes", grants.scopes).map((v) => `('scope', ${text("grants.scopes", v)})`)),
          ...new Set(
            stringList("grants.packages", grants.packages).map((v) => `('package', ${text("grants.packages", v)})`),
          ),
        ];
  const publicId = text("publicId", record.publicId);
  const values = [
    publicId,
    `'${hash}'`,
    nullableText("label", record.label),
    nullableText("subject", record.subject),
    text("issuedVia", oneOf("issuedVia", record.issuedVia, ISSUED_VIA)),
    text("permission", oneOf("permission", record.permission, PERMISSIONS)),
    grants === null ? "'all'" : "'listed'",
    epochMs("expiresAt", record.expiresAt),
    record.revokedAt === null ? "NULL" : epochMs("revokedAt", record.revokedAt),
    epochMs("createdAt", record.createdAt),
  ];
  const statements = [
    `INSERT INTO tokens (public_id, token_hash, label, subject, issued_via, permission, package_access, expires_at, revoked_at, created_at) VALUES (${values.join(", ")});`,
  ];
  if (entries.length > 0) {
    statements.push(
      `INSERT OR IGNORE INTO token_grants (token_id, kind, value) SELECT t.id, g.column1, g.column2 FROM tokens AS t, (VALUES ${entries.join(", ")}) AS g WHERE t.public_id = ${publicId};`,
    );
  }
  return statements.join("\n");
}

/**
 * Lists tokens. The hash column is not selected.
 * Result columns: public_id, label, subject, issued_via, permission, package_access, grants_json, expires_at, revoked_at, created_at.
 * `grants_json` is `[["scope","@acme"],["package","@acme/ui"]]` (for display).
 */
export function listTokensSql(): string {
  return "SELECT t.public_id, t.label, t.subject, t.issued_via, t.permission, t.package_access, (SELECT json_group_array(json_array(g.kind, g.value)) FROM token_grants AS g WHERE g.token_id = t.id) AS grants_json, t.expires_at, t.revoked_at, t.created_at FROM tokens AS t ORDER BY t.created_at DESC, t.id DESC";
}

/**
 * Sets revoked_at to now on tokens that are not yet revoked. Already-revoked tokens are left alone.
 * Returns the public_id of revoked rows (the CLI counts them).
 */
export function revokeTokenSql(publicId: string, now: Date): string {
  return `UPDATE tokens SET revoked_at = ${epochMs("now", now)} WHERE public_id = ${text("publicId", publicId)} AND revoked_at IS NULL RETURNING public_id`;
}

/** Revokes every unrevoked token with this subject (ADR-06 §4). Returns the public_id of revoked rows (the CLI counts them). */
export function revokeTokensBySubjectSql(subject: string, now: Date): string {
  return `UPDATE tokens SET revoked_at = ${epochMs("now", now)} WHERE subject = ${text("subject", subject)} AND revoked_at IS NULL RETURNING public_id`;
}

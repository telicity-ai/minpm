import type { TrustedPublisherProvider, TrustedPublisherRecord } from "@minpm/storage-ports";
import { epochMs, integer, nullableText, oneOf, text } from "./sql-literal.ts";

/**
 * Builds SQL the operator CLI (`minpm trust ...`) runs with `wrangler d1 execute` (ADR-07 §8).
 *
 * Import only as `@minpm/metadata-d1/trust-sql`. Like `token-sql`, pure string functions with no D1 types.
 * The caller validates shapes (package name, GitHub name, workflow file name) with registry-core. This module only blocks injection.
 * `trusted_publishers` columns follow migrations/0004. D1AuthStore must read the same record (authStoreContract).
 */

const PROVIDERS: readonly TrustedPublisherProvider[] = ["github"];

/**
 * Inserts one policy row. If the package already has `maxPerPackage` policies, inserts nothing (no result row).
 * A duplicate policy fails on the UNIQUE constraint. Returns the id of the inserted row.
 */
export function insertTrustedPublisherSql(record: Omit<TrustedPublisherRecord, "id">, maxPerPackage: number): string {
  const packageName = text("packageName", record.packageName);
  const values = [
    packageName,
    text("provider", oneOf("provider", record.provider, PROVIDERS)),
    text("owner", record.owner),
    text("repository", record.repository),
    text("workflow", record.workflow),
    nullableText("environment", record.environment),
    epochMs("createdAt", record.createdAt),
  ];
  return `INSERT INTO trusted_publishers (package_name, provider, owner, repository, workflow, environment, created_at) SELECT ${values.join(", ")} WHERE (SELECT COUNT(*) FROM trusted_publishers WHERE package_name = ${packageName}) < ${integer("maxPerPackage", maxPerPackage)} RETURNING id`;
}

/** Lists policies. A package name limits the result to that package. Columns: id, package_name, provider, owner, repository, workflow, environment, created_at */
export function listTrustedPublishersSql(packageName?: string): string {
  const where = packageName === undefined ? "" : ` WHERE package_name = ${text("packageName", packageName)}`;
  return `SELECT id, package_name, provider, owner, repository, workflow, environment, created_at FROM trusted_publishers${where} ORDER BY package_name, id`;
}

/** Deletes one policy. Returns the deleted row's id and package_name (no result row if missing). */
export function deleteTrustedPublisherSql(id: number): string {
  return `DELETE FROM trusted_publishers WHERE id = ${integer("id", id)} RETURNING id, package_name`;
}

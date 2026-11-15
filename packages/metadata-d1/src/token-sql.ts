import type { TokenIssuedVia, TokenPermission, TokenRecord } from "@minpm/storage-ports";
import { epochMs, nullableText, oneOf, stringList, text } from "./sql-literal.ts";

/**
 * 운영자 CLI(`minpm token ...`)가 `wrangler d1 execute`로 실행할 SQL을 만든다 (docs/plan/m1.md).
 *
 * 이 파일은 `@minpm/metadata-d1/token-sql`로만 import한다. D1 타입이나 Workers API를 쓰지 않는 순수 문자열 함수여서
 * CLI(Node)가 가져갈 수 있다. `tokens`·`token_grants` 컬럼 정의는 migrations/0004를 따른다.
 * D1AuthStore가 이 SQL로 기록한 행을 같은 TokenRecord로 읽어야 한다 (authStoreContract).
 * 토큰 원문은 이 함수에 들어오지 않는다. 해시만 쓴다. 값을 넣는 규칙은 `sql-literal.ts`를 본다.
 */

const ISSUED_VIA: readonly TokenIssuedVia[] = ["cli", "web", "device", "oidc"];
const PERMISSIONS: readonly TokenPermission[] = ["read", "publish", "admin"];
const TOKEN_HASH = /^[0-9a-f]{64}$/;

/**
 * 토큰 한 행과 grant를 넣는 SQL. 문장마다 한 줄이다.
 *
 * `grants`가 null이면 `package_access = 'all'`(제한 없음) 한 문장이다. 값이 있으면 `'listed'`로 토큰을 먼저 넣고
 * 다음 문장에서 grant를 넣는다. 두 번째 문장이 실패해도 토큰은 더 적게 허용할 뿐 넓어지지 않는다(fail-closed).
 * 두 목록이 모두 비면 아무 패키지도 허용하지 않는 토큰이다.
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
 * 토큰 목록 조회. 해시 컬럼은 고르지 않는다.
 * 결과 열: public_id, label, subject, issued_via, permission, package_access, grants_json, expires_at, revoked_at, created_at.
 * `grants_json`은 `[["scope","@acme"],["package","@acme/ui"]]` 형태다(표시용).
 */
export function listTokensSql(): string {
  return "SELECT t.public_id, t.label, t.subject, t.issued_via, t.permission, t.package_access, (SELECT json_group_array(json_array(g.kind, g.value)) FROM token_grants AS g WHERE g.token_id = t.id) AS grants_json, t.expires_at, t.revoked_at, t.created_at FROM tokens AS t ORDER BY t.created_at DESC, t.id DESC";
}

/**
 * 아직 회수되지 않은 토큰의 revoked_at을 now로 채운다. 이미 회수된 토큰은 건드리지 않는다.
 * 회수된 행의 public_id를 돌려준다(CLI가 회수 건수를 센다).
 */
export function revokeTokenSql(publicId: string, now: Date): string {
  return `UPDATE tokens SET revoked_at = ${epochMs("now", now)} WHERE public_id = ${text("publicId", publicId)} AND revoked_at IS NULL RETURNING public_id`;
}

/** 주체(subject)가 같은 미회수 토큰을 모두 회수한다 (ADR-06 §4). 회수된 행의 public_id를 돌려준다(CLI가 회수 건수를 센다). */
export function revokeTokensBySubjectSql(subject: string, now: Date): string {
  return `UPDATE tokens SET revoked_at = ${epochMs("now", now)} WHERE subject = ${text("subject", subject)} AND revoked_at IS NULL RETURNING public_id`;
}

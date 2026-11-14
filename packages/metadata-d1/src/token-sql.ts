import type { TokenIssuedVia, TokenPermission, TokenRecord } from "@minpm/storage-ports";

/**
 * 운영자 CLI(`minpm token ...`)가 `wrangler d1 execute`로 실행할 SQL을 만든다 (docs/plan/m1.md).
 *
 * 이 파일은 `@minpm/metadata-d1/token-sql`로만 import한다. D1 타입이나 Workers API를 쓰지 않는 순수 문자열 함수여서
 * CLI(Node)가 가져갈 수 있다. `tokens` 컬럼 정의는 migrations/0002를 따른다.
 * D1AuthStore가 이 SQL로 기록한 행을 같은 TokenRecord로 읽어야 한다 (authStoreContract).
 * 토큰 원문은 이 함수에 들어오지 않는다. 해시만 쓴다.
 *
 * 주입 방어: 문자열 값은 SQL 리터럴로 넣고 작은따옴표를 두 배로 이스케이프한다(SQLite 리터럴에서 특수한 문자는 `'`뿐이다).
 * 제어 문자(U+0000–U+001F, U+007F)는 거부한다. NUL은 리터럴을 자르고, D1 `exec()`는 줄바꿈으로 문장을 나누기 때문이다.
 * 그래서 결과 SQL은 항상 한 줄이다. 숫자는 정수임을 확인한 뒤에만 보간한다.
 * 오류 메시지에는 어느 필드가 왜 틀렸는지만 적고 값은 넣지 않는다(해시 자리에 토큰 원문이 들어와도 새지 않게).
 */

const ISSUED_VIA: readonly TokenIssuedVia[] = ["cli", "web", "device", "oidc"];
const PERMISSIONS: readonly TokenPermission[] = ["read", "publish", "admin"];
const TOKEN_HASH = /^[0-9a-f]{64}$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: 제어 문자를 거부하는 것이 목적이다.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function text(field: string, value: unknown): string {
  if (typeof value !== "string") throw new Error(`${field} must be a string`);
  if (CONTROL_CHARS.test(value)) throw new Error(`${field} must not contain control characters`);
  return `'${value.replaceAll("'", "''")}'`;
}

function nullableText(field: string, value: unknown): string {
  return value === null ? "NULL" : text(field, value);
}

function oneOf<T extends string>(field: string, value: unknown, allowed: readonly T[]): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new Error(`${field} must be one of: ${allowed.join(", ")}`);
  }
  return value as T;
}

function epochMs(field: string, value: unknown): string {
  if (!(value instanceof Date)) throw new Error(`${field} must be a Date`);
  const ms = value.getTime();
  if (!Number.isSafeInteger(ms)) throw new Error(`${field} must be a valid Date`);
  return String(ms);
}

function scopesJson(permission: unknown, packageScopes: unknown): string {
  const scopes: { permission: TokenPermission; packageScopes?: string[] } = {
    permission: oneOf("permission", permission, PERMISSIONS),
  };
  if (packageScopes !== null) {
    if (!Array.isArray(packageScopes) || packageScopes.some((s) => typeof s !== "string")) {
      throw new Error("packageScopes must be null or an array of strings");
    }
    scopes.packageScopes = packageScopes;
  }
  return JSON.stringify(scopes);
}

/** 토큰 한 행을 넣는 INSERT 한 문장. `packageScopes`가 null이면 scopes_json에서 키를 생략한다(제한 없음). `[]`는 어떤 scope도 허용하지 않는다. */
export function insertTokenSql(record: TokenRecord): string {
  const hash = record.tokenHash;
  if (typeof hash !== "string" || !TOKEN_HASH.test(hash)) {
    throw new Error("tokenHash must be 64 lowercase hex characters");
  }
  const values = [
    text("publicId", record.publicId),
    `'${hash}'`,
    nullableText("label", record.label),
    nullableText("subject", record.subject),
    text("issuedVia", oneOf("issuedVia", record.issuedVia, ISSUED_VIA)),
    text("scopesJson", scopesJson(record.permission, record.packageScopes)),
    epochMs("expiresAt", record.expiresAt),
    record.revokedAt === null ? "NULL" : epochMs("revokedAt", record.revokedAt),
    epochMs("createdAt", record.createdAt),
  ];
  return `INSERT INTO tokens (public_id, token_hash, label, subject, issued_via, scopes_json, expires_at, revoked_at, created_at) VALUES (${values.join(", ")})`;
}

/** 토큰 목록 조회. 해시 컬럼은 고르지 않는다. 결과 열: public_id, label, subject, issued_via, scopes_json, expires_at, revoked_at, created_at */
export function listTokensSql(): string {
  return "SELECT public_id, label, subject, issued_via, scopes_json, expires_at, revoked_at, created_at FROM tokens ORDER BY created_at DESC, id DESC";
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

import type { TokenRecord } from "@minpm/storage-ports";

/**
 * 운영자 CLI(`minpm token ...`)가 `wrangler d1 execute`로 실행할 SQL을 만든다 (docs/plan/m1.md).
 *
 * 이 파일은 `@minpm/metadata-d1/token-sql`로만 import한다. D1 타입이나 Workers API를 쓰지 않는 순수 문자열 함수여서
 * CLI(Node)가 가져갈 수 있다. 값은 SQL 리터럴로 이스케이프한다(작은따옴표 두 배). `tokens` 컬럼 정의는 migrations/0002를 따른다.
 * D1AuthStore가 이 SQL로 기록한 행을 같은 TokenRecord로 읽어야 한다 (authStoreContract).
 * 토큰 원문은 이 함수에 들어오지 않는다. 해시만 쓴다.
 */

/** 토큰 한 행을 넣는 INSERT 한 문장. */
export function insertTokenSql(_record: TokenRecord): string {
  throw new Error("insertTokenSql is not implemented yet");
}

/** 토큰 목록 조회. 해시 컬럼은 고르지 않는다. 결과 열: public_id, label, subject, issued_via, scopes_json, expires_at, revoked_at, created_at */
export function listTokensSql(): string {
  throw new Error("listTokensSql is not implemented yet");
}

/** 아직 회수되지 않은 토큰의 revoked_at을 now로 채운다. 이미 회수된 토큰은 건드리지 않는다. */
export function revokeTokenSql(_publicId: string, _now: Date): string {
  throw new Error("revokeTokenSql is not implemented yet");
}

/** 주체(subject)가 같은 미회수 토큰을 모두 회수한다 (ADR-06 §4). */
export function revokeTokensBySubjectSql(_subject: string, _now: Date): string {
  throw new Error("revokeTokensBySubjectSql is not implemented yet");
}

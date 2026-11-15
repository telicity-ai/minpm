import type { TrustedPublisherProvider, TrustedPublisherRecord } from "@minpm/storage-ports";
import { epochMs, integer, nullableText, oneOf, text } from "./sql-literal.ts";

/**
 * 운영자 CLI(`minpm trust ...`)가 `wrangler d1 execute`로 실행할 SQL을 만든다 (ADR-07 §8).
 *
 * `@minpm/metadata-d1/trust-sql`로만 import한다. `token-sql`처럼 D1 타입을 쓰지 않는 순수 문자열 함수다.
 * 값의 형식(패키지 이름, GitHub 이름, workflow 파일 이름)은 호출자가 registry-core로 검증한다. 여기서는 주입만 막는다.
 * `trusted_publishers` 컬럼 정의는 migrations/0004를 따른다. D1AuthStore가 같은 레코드로 읽어야 한다 (authStoreContract).
 */

const PROVIDERS: readonly TrustedPublisherProvider[] = ["github"];

/**
 * 정책 한 행을 넣는다. 그 패키지의 정책이 이미 `maxPerPackage`개면 넣지 않는다(결과 행 없음).
 * 같은 정책이 이미 있으면 UNIQUE 제약으로 실패한다. 넣은 행의 id를 돌려준다.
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

/** 정책 목록. 패키지 이름을 주면 그 패키지만. 결과 열: id, package_name, provider, owner, repository, workflow, environment, created_at */
export function listTrustedPublishersSql(packageName?: string): string {
  const where = packageName === undefined ? "" : ` WHERE package_name = ${text("packageName", packageName)}`;
  return `SELECT id, package_name, provider, owner, repository, workflow, environment, created_at FROM trusted_publishers${where} ORDER BY package_name, id`;
}

/** 정책 하나를 지운다. 지운 행의 id와 package_name을 돌려준다(없으면 결과 행 없음). */
export function deleteTrustedPublisherSql(id: number): string {
  return `DELETE FROM trusted_publishers WHERE id = ${integer("id", id)} RETURNING id, package_name`;
}

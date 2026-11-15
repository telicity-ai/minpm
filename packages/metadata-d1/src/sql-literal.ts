/**
 * 운영자 CLI가 `wrangler d1 execute`로 실행할 SQL에 값을 넣는 규칙 (`token-sql.ts`, `trust-sql.ts`).
 *
 * 주입 방어: 문자열 값은 SQL 리터럴로 넣고 작은따옴표를 두 배로 이스케이프한다(SQLite 리터럴에서 특수한 문자는 `'`뿐이다).
 * 제어 문자(U+0000–U+001F, U+007F)는 거부한다. NUL은 리터럴을 자르고, D1 `exec()`는 줄바꿈으로 문장을 나누기 때문이다.
 * 그래서 값이 문장을 나누거나 끝낼 수 없다. 문장 사이의 줄바꿈은 SQL을 만드는 함수만 넣는다. 숫자는 정수임을 확인한 뒤에만 보간한다.
 * 오류 메시지에는 어느 필드가 왜 틀렸는지만 적고 값은 넣지 않는다(해시 자리에 토큰 원문이 들어와도 새지 않게).
 */

// biome-ignore lint/suspicious/noControlCharactersInRegex: 제어 문자를 거부하는 것이 목적이다.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

export function text(field: string, value: unknown): string {
  if (typeof value !== "string") throw new Error(`${field} must be a string`);
  if (CONTROL_CHARS.test(value)) throw new Error(`${field} must not contain control characters`);
  return `'${value.replaceAll("'", "''")}'`;
}

export function nullableText(field: string, value: unknown): string {
  return value === null ? "NULL" : text(field, value);
}

export function oneOf<T extends string>(field: string, value: unknown, allowed: readonly T[]): T {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    throw new Error(`${field} must be one of: ${allowed.join(", ")}`);
  }
  return value as T;
}

export function epochMs(field: string, value: unknown): string {
  if (!(value instanceof Date)) throw new Error(`${field} must be a Date`);
  const ms = value.getTime();
  if (!Number.isSafeInteger(ms)) throw new Error(`${field} must be a valid Date`);
  return String(ms);
}

export function integer(field: string, value: unknown): string {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new Error(`${field} must be an integer`);
  return String(value);
}

export function stringList(field: string, value: unknown): string[] {
  if (!Array.isArray(value) || value.some((s) => typeof s !== "string")) {
    throw new Error(`${field} must be an array of strings`);
  }
  return value as string[];
}

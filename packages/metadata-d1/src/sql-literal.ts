/**
 * Rules for interpolating values into SQL the operator CLI runs with `wrangler d1 execute` (`token-sql.ts`, `trust-sql.ts`).
 *
 * Injection defense: string values are SQL literals with single quotes doubled (the only special character in a SQLite literal is `'`).
 * Control characters (U+0000–U+001F, U+007F) are rejected. NUL truncates a literal, and D1 `exec()` splits statements on newlines.
 * A value therefore cannot split or end a statement. Only the SQL builders insert newlines between statements. Numbers are interpolated only after they are confirmed to be integers.
 * Error messages say which field is wrong and why, never the value (so a token plaintext in the hash slot cannot leak).
 */

// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point.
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

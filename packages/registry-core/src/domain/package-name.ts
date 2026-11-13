import validate from "validate-npm-package-name";

declare const validated: unique symbol;

/**
 * npm 이름 규칙을 통과한 패키지 이름.
 *
 * `parsePackageName()`으로만 만들 수 있다 (brand 타입). 이 타입을 받는 코드는 이름이 이미 검증됐음을 전제할 수 있다.
 * 이름의 정규 형태(`@scope/name`)는 이 모듈이, URL 경로 형태는 `package-path.ts`가 맡는다.
 */
export interface PackageName {
  readonly [validated]: true;
  /** 전체 이름. `@acme/ui` 또는 `lodash` */
  readonly name: string;
  /** `@acme` 형태의 scope. unscoped 패키지면 null */
  readonly scope: string | null;
  /** scope를 뺀 이름. tarball 파일명(`ui-1.0.0.tgz`)에 쓴다. */
  readonly unscopedName: string;
}

export type PackageNameResult = { ok: true; value: PackageName } | { ok: false; errors: string[] };

/**
 * npm 공식 이름 규칙(validate-npm-package-name)으로 검증한다.
 *
 * - `publish`: 신규 패키지 규칙. 대문자, Node 내장 모듈 이름, 214자 초과, `~'!()*`를 거부한다.
 * - `read`: 기존 패키지 규칙. 예전에 허용되던 이름(예: `JSONStream`)도 조회할 수 있다.
 *
 * 어느 scope에 게시할 수 있는지는 이름 규칙이 아니라 정책(`policy.ts`, §7.1)에서 정한다.
 */
export function parsePackageName(raw: string, purpose: "read" | "publish"): PackageNameResult {
  const result = validate(raw);
  const valid = purpose === "publish" ? result.validForNewPackages : result.validForOldPackages;
  if (!valid) {
    const warnings = purpose === "publish" ? (result.warnings ?? []) : [];
    return { ok: false, errors: [...(result.errors ?? []), ...warnings] };
  }
  // 규칙을 통과한 이름이 `@`로 시작하면 항상 `@scope/name` 형태다.
  const slash = raw.indexOf("/");
  const value = (
    raw.startsWith("@")
      ? { name: raw, scope: raw.slice(0, slash), unscopedName: raw.slice(slash + 1) }
      : { name: raw, scope: null, unscopedName: raw }
  ) as PackageName;
  return { ok: true, value };
}

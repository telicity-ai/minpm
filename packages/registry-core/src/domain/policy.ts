import type { PackageName } from "./package-name.ts";

/** 토큰 권한 수준 (§6.1). 상위 수준은 하위 수준을 포함한다. */
export type Permission = "read" | "publish" | "admin";

const RANK: Record<Permission, number> = { read: 0, publish: 1, admin: 2 };

export interface TokenScopes {
  permission: Permission;
  /** 지정하면 이 scope(`@acme` 등)의 패키지에만 접근할 수 있다. */
  packageScopes?: string[];
}

export function hasPermission(granted: Permission, required: Permission): boolean {
  return RANK[granted] >= RANK[required];
}

/**
 * 토큰의 scope 제한이 이 패키지를 허용하는지 판정한다.
 *
 * - `packageScopes`를 지정하지 않으면 제한이 없으므로 모든 패키지를 허용한다.
 * - 지정하면 그 scope에 속한 패키지만 허용한다. unscoped 패키지는 어느 scope에도 속하지 않아 거부한다.
 */
export function isInScope(pkg: PackageName, packageScopes: readonly string[] | undefined): boolean {
  if (packageScopes === undefined) {
    return true;
  }
  return pkg.scope !== null && packageScopes.includes(pkg.scope);
}

// TODO(M1): Bearer 토큰 검증 — prefix 조회 + pepper keyed hash의 시간 일정 비교 (§6.1)
// TODO(P1): reserved private scope / npmjs proxy 라우팅 정책 (§7.1)

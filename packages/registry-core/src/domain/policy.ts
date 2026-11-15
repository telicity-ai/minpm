import type { PackageName } from "./package-name.ts";

/** 토큰 권한 수준 (§6.1). 상위 수준은 하위 수준을 포함한다. */
export type Permission = "read" | "publish" | "admin";

const RANK: Record<Permission, number> = { read: 0, publish: 1, admin: 2 };

/** 토큰이 접근할 수 있는 패키지 목록 (ADR-07 §5). 두 목록이 모두 비면 아무 패키지도 허용하지 않는다. */
export interface PackageGrants {
  /** `@acme` 형태. 이 scope의 모든 패키지를 허용한다. */
  scopes: readonly string[];
  /** `@acme/ui` 형태의 전체 이름. 그 패키지 하나를 허용한다. */
  packages: readonly string[];
}

export interface TokenScopes {
  permission: Permission;
  /** 지정하면 이 목록의 패키지에만 접근할 수 있다. 생략하면 제한이 없다. */
  grants?: PackageGrants;
}

/** 인증을 통과한 호출자. 토큰 원문·해시는 담지 않는다. 로그에는 `tokenId`(공개 식별자)만 남긴다. */
export interface Principal {
  tokenId: string;
  /** `/-/whoami`의 `username`으로 돌려준다. */
  label: string | null;
  scopes: TokenScopes;
}

export function hasPermission(granted: Permission, required: Permission): boolean {
  return RANK[granted] >= RANK[required];
}

/**
 * 토큰의 패키지 제한이 이 패키지를 허용하는지 판정한다.
 *
 * - `grants`를 지정하지 않으면 제한이 없으므로 모든 패키지를 허용한다.
 * - 지정하면 scope 목록에 든 scope의 패키지와 패키지 목록에 든 이름만 허용한다.
 *   unscoped 패키지는 어느 scope에도 속하지 않으므로 패키지 목록에 이름이 있어야 한다.
 */
export function isInScope(pkg: PackageName, grants: PackageGrants | undefined): boolean {
  if (grants === undefined) {
    return true;
  }
  return (pkg.scope !== null && grants.scopes.includes(pkg.scope)) || grants.packages.includes(pkg.name);
}

/**
 * 인증된 호출자가 이 라우트를 쓸 수 있는지 판정한다 (INV-4의 권한 단계).
 * 라우트가 패키지를 다루지 않으면 pkg는 null이고 권한 수준만 본다.
 */
export function checkAccess(principal: Principal, required: Permission, pkg: PackageName | null): "ok" | "forbidden" {
  if (!hasPermission(principal.scopes.permission, required)) {
    return "forbidden";
  }
  if (pkg !== null && !isInScope(pkg, principal.scopes.grants)) {
    return "forbidden";
  }
  return "ok";
}

// TODO(P1): reserved private scope / npmjs proxy 라우팅 정책 (§7.1)

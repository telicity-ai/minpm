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

// TODO(M1): Bearer 토큰 검증 — prefix 조회 + pepper keyed hash의 시간 일정 비교 (§6.1)
// TODO(M1): package scope allowlist 판정
// TODO(P1): reserved private scope / npmjs proxy 라우팅 정책 (§7.1)

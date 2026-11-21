import type { PackageName } from "./package-name.ts";

/** Token permission level (§6.1). A higher level includes the lower levels. */
export type Permission = "read" | "publish" | "admin";

const RANK: Record<Permission, number> = { read: 0, publish: 1, admin: 2 };

/** Packages the token may access (ADR-07 §5). If both lists are empty, no package is allowed. */
export interface PackageGrants {
  /** `@acme` form. Allows every package in this scope. */
  scopes: readonly string[];
  /** Full name in `@acme/ui` form. Allows that one package. */
  packages: readonly string[];
}

export interface TokenScopes {
  permission: Permission;
  /** When set, access is limited to packages in this list. When omitted, there is no limit. */
  grants?: PackageGrants;
}

/** Authenticated caller. Does not carry the token plaintext or hash. Logs keep only `tokenId` (the public identifier). */
export interface Principal {
  tokenId: string;
  /** Returned as `username` from `/-/whoami`. */
  label: string | null;
  scopes: TokenScopes;
}

export function hasPermission(granted: Permission, required: Permission): boolean {
  return RANK[granted] >= RANK[required];
}

/**
 * Decides whether the token's package limit allows this package.
 *
 * - If `grants` is omitted there is no limit, so every package is allowed.
 * - If it is set, only packages in a listed scope and names in the package list are allowed.
 *   An unscoped package belongs to no scope, so its name must be in the package list.
 */
export function isInScope(pkg: PackageName, grants: PackageGrants | undefined): boolean {
  if (grants === undefined) {
    return true;
  }
  return (pkg.scope !== null && grants.scopes.includes(pkg.scope)) || grants.packages.includes(pkg.name);
}

/**
 * Decides whether an authenticated caller may use this route (the permission step of INV-4).
 * If the route does not deal with a package, pkg is null and only the permission level is checked.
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

// TODO(P1): reserved private scope / npmjs proxy routing policy (§7.1)

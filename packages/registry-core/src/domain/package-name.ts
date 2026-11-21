import validate from "validate-npm-package-name";

declare const validated: unique symbol;

/**
 * A package name that passed npm's naming rules.
 *
 * Can be created only by `parsePackageName()` (branded type). Code that receives this type may assume the name is already validated.
 * This module owns the canonical form (`@scope/name`); `package-path.ts` owns the URL path form.
 */
export interface PackageName {
  readonly [validated]: true;
  /** Full name. `@acme/ui` or `lodash` */
  readonly name: string;
  /** Scope in `@acme` form. Null for an unscoped package */
  readonly scope: string | null;
  /** Name without the scope. Used in the tarball filename (`ui-1.0.0.tgz`). */
  readonly unscopedName: string;
}

export type PackageNameResult = { ok: true; value: PackageName } | { ok: false; errors: string[] };

/**
 * Validates with npm's official naming rules (validate-npm-package-name).
 *
 * - `publish`: rules for new packages. Rejects uppercase, Node built-in module names, more than 214 characters, and `~'!()*`.
 * - `read`: rules for existing packages. Names that used to be allowed (for example `JSONStream`) can still be looked up.
 *
 * Which scopes may be published is decided by policy (`policy.ts`, §7.1), not by the naming rules.
 */
export function parsePackageName(raw: string, purpose: "read" | "publish"): PackageNameResult {
  const result = validate(raw);
  const valid = purpose === "publish" ? result.validForNewPackages : result.validForOldPackages;
  if (!valid) {
    const warnings = purpose === "publish" ? (result.warnings ?? []) : [];
    return { ok: false, errors: [...(result.errors ?? []), ...warnings] };
  }
  // A name that passed the rules and starts with `@` is always `@scope/name`.
  const slash = raw.indexOf("/");
  const value = (
    raw.startsWith("@")
      ? { name: raw, scope: raw.slice(0, slash), unscopedName: raw.slice(slash + 1) }
      : { name: raw, scope: null, unscopedName: raw }
  ) as PackageName;
  return { ok: true, value };
}

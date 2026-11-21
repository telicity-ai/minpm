/**
 * Rules for package names in registry URL paths. The path shape matches registry.npmjs.org.
 *
 * `package-name.ts` owns the canonical form and validation; `tarball.ts` owns tarball path generation.
 * The reserved segment and the split function live here so the reader (router) and the writer (tarball) share one rule.
 */

/**
 * Reserved segment that cannot be a package name. Names cannot start with `-` under the naming rules, so there is no collision.
 *
 *   /-/ping, /-/whoami, /-/package/{name}/dist-tags   first segment
 *   /{name}/-/{name}-{version}.tgz                    segment before the tarball
 */
export const RESERVED_SEGMENT = "-";

export interface PackagePathSplit {
  /** Package name before validation. `@acme/ui` or `lodash` */
  rawName: string;
  /** Segments remaining after the name */
  rest: string[];
}

/**
 * Splits the package name off the front of decoded path segments. Does not validate the name.
 *
 * - `@scope%2fname` (npm client default): one segment decodes to `@scope/name`.
 * - `@scope/name`: scope and name arrive as separate segments.
 *
 * Returns null when the name slot is empty (including a scope-only path such as `/@scope`).
 */
export function splitPackagePath(segments: readonly string[]): PackagePathSplit | null {
  const [first, ...rest] = segments;
  if (first === undefined) {
    return null;
  }
  if (first.startsWith("@") && !first.includes("/")) {
    const [name, ...tail] = rest;
    return name === undefined ? null : { rawName: `${first}/${name}`, rest: tail };
  }
  return { rawName: first, rest };
}

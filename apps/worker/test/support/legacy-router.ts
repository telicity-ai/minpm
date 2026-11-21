import {
  type PackageName,
  type Permission,
  parsePackageName,
  RESERVED_SEGMENT,
  splitPackagePath,
} from "@minpm/registry-core";

/**
 * Test-only oracle. The hand-rolled router used before the move to Hono, left as it was.
 *
 * Not used in production code. `routing.differential.test.ts` feeds the same input to this router and the real Hono pipeline
 * and compares the results. This file is the reference for rules such as "decode once", reserved segments, and 405,
 * so do not change it unless a routing rule is being changed on purpose.
 *
 * §4.1 MVP HTTP routes. Path rules match registry.npmjs.org.
 *
 *   GET    /{name}                               packument
 *   PUT    /{name}                               publish
 *   GET    /{name}/{version}                     version manifest
 *   GET    /@scope/name/-/name-1.0.0.tgz         tarball (unscoped: /name/-/name-1.0.0.tgz)
 *   GET    /-/package/{name}/dist-tags           dist-tag list
 *   PUT    /-/package/{name}/dist-tags/{tag}     set a dist-tag
 *   DELETE /-/package/{name}/dist-tags/{tag}     delete a dist-tag
 *   POST   /-/npm/v1/oidc/token/exchange/package/{name}   CI OIDC exchange (ADR-07)
 *
 * {name} accepts both `@scope%2fname` (the npm client default) and `@scope/name`.
 *
 * This file is the controller layer that turns an HTTP method and path into a Route. How a package name is read and validated
 * is decided by registry-core's domain rules (`splitPackagePath`, `parsePackageName`); this file does not interpret them itself.
 */
export type Route =
  | { name: "ping" }
  | { name: "whoami" }
  | { name: "web.authorize" }
  | { name: "web.authorize.decide" }
  | { name: "auth.token" }
  | { name: "oidc.exchange"; pkg: PackageName }
  | { name: "packument"; pkg: PackageName }
  | { name: "version"; pkg: PackageName; version: string }
  | { name: "tarball"; pkg: PackageName; filename: string }
  | { name: "publish"; pkg: PackageName }
  | { name: "distTags.list"; pkg: PackageName }
  | { name: "distTags.set"; pkg: PackageName; tag: string }
  | { name: "distTags.remove"; pkg: PackageName; tag: string };

/** Minimum permission per route. null allows the route without authentication. */
export const ROUTE_PERMISSIONS: Record<Route["name"], Permission | null> = {
  ping: null,
  whoami: "read",
  "web.authorize": null,
  "web.authorize.decide": null,
  "auth.token": null,
  "oidc.exchange": null,
  packument: "read",
  version: "read",
  tarball: "read",
  publish: "publish",
  "distTags.list": "read",
  "distTags.set": "publish",
  "distTags.remove": "publish",
};

export type MatchResult =
  | { kind: "route"; route: Route }
  | { kind: "not-found" }
  | { kind: "method-not-allowed"; allow: string[] }
  | { kind: "bad-request"; reason: string };

/**
 * Splits the encoded raw pathname on `/` and decodes each segment exactly once.
 * It does not rely on the framework's implicit decoding, so double decoding (`%252f` → `/`) does not happen (§4.1, §10.2).
 * Package names are validated with npm name rules. Publish uses the new-package rules; everything else uses the existing-package rules.
 */
export function matchRoute(method: string, rawPathname: string): MatchResult {
  let segments: string[];
  try {
    segments = rawPathname.split("/").slice(1).map(decodeURIComponent);
  } catch {
    return { kind: "bad-request", reason: "malformed percent-encoding in path" };
  }
  if (segments.length === 0 || segments.includes("")) {
    return { kind: "not-found" };
  }
  return segments[0] === RESERVED_SEGMENT ? matchSpecial(method, segments.slice(1)) : matchPackage(method, segments);
}

function matchSpecial(method: string, segments: string[]): MatchResult {
  const [first, ...rest] = segments;
  if (rest.length === 0 && first === "ping") {
    return byMethod(method, { GET: () => route({ name: "ping" }) });
  }
  if (rest.length === 0 && first === "whoami") {
    return byMethod(method, { GET: () => route({ name: "whoami" }) });
  }
  if (rest.length === 1 && first === "web" && rest[0] === "authorize") {
    return byMethod(method, {
      GET: () => route({ name: "web.authorize" }),
      POST: () => route({ name: "web.authorize.decide" }),
    });
  }
  if (rest.length === 1 && first === "auth" && rest[0] === "token") {
    return byMethod(method, { POST: () => route({ name: "auth.token" }) });
  }
  if (first === "npm" && rest.slice(0, 5).join("/") === "v1/oidc/token/exchange/package") {
    const split = splitPackagePath(rest.slice(5));
    if (split === null || split.rest.length > 0) {
      return { kind: "not-found" };
    }
    const { rawName } = split;
    return byMethod(method, {
      POST: () => withPackage(rawName, "publish", (pkg) => ({ name: "oidc.exchange", pkg })),
    });
  }
  if (first !== "package") {
    return { kind: "not-found" };
  }
  const split = splitPackagePath(rest);
  if (split?.rest[0] !== "dist-tags" || split.rest.length > 2) {
    return { kind: "not-found" };
  }
  const { rawName } = split;
  const tag = split.rest[1];
  if (tag === undefined) {
    return byMethod(method, {
      GET: () => withPackage(rawName, "read", (pkg) => ({ name: "distTags.list", pkg })),
    });
  }
  return byMethod(method, {
    PUT: () => withPackage(rawName, "read", (pkg) => ({ name: "distTags.set", pkg, tag })),
    DELETE: () => withPackage(rawName, "read", (pkg) => ({ name: "distTags.remove", pkg, tag })),
  });
}

function matchPackage(method: string, segments: string[]): MatchResult {
  const split = splitPackagePath(segments);
  if (split === null) {
    return { kind: "not-found" };
  }
  const { rawName, rest } = split;
  const [first, second] = rest;
  if (first === undefined) {
    return byMethod(method, {
      GET: () => withPackage(rawName, "read", (pkg) => ({ name: "packument", pkg })),
      PUT: () => withPackage(rawName, "publish", (pkg) => ({ name: "publish", pkg })),
    });
  }
  if (rest.length === 1 && first !== RESERVED_SEGMENT) {
    return byMethod(method, {
      GET: () => withPackage(rawName, "read", (pkg) => ({ name: "version", pkg, version: first })),
    });
  }
  if (rest.length === 2 && first === RESERVED_SEGMENT && second !== undefined) {
    const tarball = () => withPackage(rawName, "read", (pkg) => ({ name: "tarball", pkg, filename: second }));
    return byMethod(method, { GET: tarball, HEAD: tarball });
  }
  return { kind: "not-found" };
}

function withPackage(rawName: string, purpose: "read" | "publish", build: (pkg: PackageName) => Route): MatchResult {
  const parsed = parsePackageName(rawName, purpose);
  if (!parsed.ok) {
    return { kind: "bad-request", reason: `invalid package name "${rawName}": ${parsed.errors.join("; ")}` };
  }
  return route(build(parsed.value));
}

function route(r: Route): MatchResult {
  return { kind: "route", route: r };
}

function byMethod(method: string, routes: Record<string, () => MatchResult>): MatchResult {
  // Object.hasOwn: a method name such as `__proto__` must not pick up the prototype.
  const match = Object.hasOwn(routes, method) ? routes[method] : undefined;
  return match ? match() : { kind: "method-not-allowed", allow: Object.keys(routes) };
}

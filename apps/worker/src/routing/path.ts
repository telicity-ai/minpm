import { RESERVED_SEGMENT, splitPackagePath } from "@minpm/registry-core";

export type RoutingPathResult = { ok: true; path: string } | { ok: false; status: 400 | 404; reason: string };

/** Segment that precedes the name in `/-/package/{name}/dist-tags` */
const PACKAGE_SEGMENT = "package";

/** Segments that precede the name in `/-/npm/v1/oidc/token/exchange/package/{name}` (npm trusted publishing, ADR-07 §1) */
const OIDC_EXCHANGE_SEGMENTS = ["npm", "v1", "oidc", "token", "exchange", "package"];

/**
 * Turns an encoded raw pathname inside the registry into the canonical path Hono routes on.
 *
 * 1. Splits on `/` and decodes each segment exactly once (§4.1, §10.2). Broken encoding is 400; an empty segment is 404.
 * 2. Reads the package-name position with registry-core's `splitPackagePath` and collapses it into one segment (`@scope/name`).
 *    `@scope%2fname` and `@scope/name` become the same canonical path, so a route only needs to declare `/:name`.
 * 3. Encodes each segment again. When Hono decodes parameters such as `:name`, decoding happens once for the whole path.
 *    (`%252f` stays a literal `%2f` and does not become a slash.)
 *
 * Because decoding happens before routing, an encoded reserved segment such as `%2d` (`-`) cannot bypass route-structure checks.
 * An empty name position (`/@scope`) is 404. Names are not validated here. Validation is decided by the route declaration's `package`.
 */
export function toRoutingPath(rawPathname: string): RoutingPathResult {
  let segments: string[];
  try {
    segments = rawPathname.split("/").slice(1).map(decodeURIComponent);
  } catch {
    return { ok: false, status: 400, reason: "malformed percent-encoding in path" };
  }
  if (segments.length === 0 || segments.includes("")) {
    return notFound();
  }

  const nameAt = nameStart(segments);
  let routed = segments;
  if (nameAt !== null) {
    const split = splitPackagePath(segments.slice(nameAt));
    if (split === null) {
      return notFound();
    }
    routed = [...segments.slice(0, nameAt), split.rawName, ...split.rest];
  }
  return { ok: true, path: `/${routed.map(encodeURIComponent).join("/")}` };
}

/** Where the name starts. Other reserved paths such as `/-/ping` and `/-/whoami` have no name (null). */
function nameStart(segments: readonly string[]): number | null {
  if (segments[0] !== RESERVED_SEGMENT) {
    return 0;
  }
  if (segments[1] === PACKAGE_SEGMENT) {
    return 2;
  }
  const oidc = OIDC_EXCHANGE_SEGMENTS.every((segment, i) => segments[i + 1] === segment);
  return oidc ? OIDC_EXCHANGE_SEGMENTS.length + 1 : null;
}

function notFound(): RoutingPathResult {
  return { ok: false, status: 404, reason: "not found" };
}

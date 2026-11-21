import type { RouteDef } from "../routing/define.ts";
import { authToken } from "./auth-token.ts";
import { deleteDistTag, getDistTags, putDistTag } from "./dist-tags.ts";
import { oidcExchange } from "./oidc-exchange.ts";
import { packument, versionManifest } from "./packument.ts";
import { ping } from "./ping.ts";
import { publishPackage } from "./publish.ts";
import { tarball } from "./tarball.ts";
import { authorizeDecision, authorizePage } from "./web-authorize.ts";
import { whoami } from "./whoami.ts";

/**
 * §4.1 MVP HTTP routes. Path rules match registry.npmjs.org.
 *
 *   GET    /{name}                               packument
 *   PUT    /{name}                               publish
 *   GET    /{name}/{version}                     version manifest
 *   GET    /@scope/name/-/name-1.0.0.tgz         tarball (unscoped: /name/-/name-1.0.0.tgz)
 *   GET    /-/package/{name}/dist-tags           dist-tag list
 *   PUT    /-/package/{name}/dist-tags/{tag}     set a dist-tag
 *   DELETE /-/package/{name}/dist-tags/{tag}     delete a dist-tag
 *
 * `minpm login` (ADR-06 §3, §6). Accepted without a token and touches only auth state. Handlers do not receive the package-data port.
 *
 *   GET    /-/web/authorize                      approval page (Cloudflare Access JWT required)
 *   POST   /-/web/authorize                      approve or deny (Cloudflare Access JWT required)
 *   POST   /-/auth/token                         one-time code → token exchange (rate limit)
 *
 * CI OIDC exchange (npm trusted publishing, ADR-07). Accepted without a token; the gate verifies the OIDC JWT.
 *
 *   POST   /-/npm/v1/oidc/token/exchange/package/{name}   OIDC JWT → publish token for that package only (rate limit)
 *
 * {name} accepts both `@scope%2fname` (the npm client default) and `@scope/name`. Before routing,
 * `toRoutingPath()` collapses both forms into one segment (`:name`), so this file does not care about the name form.
 *
 * This file only declares routes. Every route must state `permission` (INV-4, fail-closed).
 * Auth endpoints with `permission: null` also state `auth`, so the gate does not build package-data adapters.
 */

/** A path segment excluding the reserved segment `-` alone, so it does not overlap `/-/ping` or `/{name}/-/{file}`. */
const SEGMENT = "(?!-(?:/|$))[^/]+";
const NAME = `:name{${SEGMENT}}`;
const VERSION = `:version{${SEGMENT}}`;

export const routes: readonly RouteDef[] = [
  { name: "ping", method: "GET", path: "/-/ping", permission: null, package: null, handle: () => ping() },
  { name: "whoami", method: "GET", path: "/-/whoami", permission: "read", package: null, handle: (ctx) => whoami(ctx) },
  {
    name: "web.authorize",
    method: "GET",
    path: "/-/web/authorize",
    permission: null,
    package: null,
    auth: "access",
    handle: (ctx) => authorizePage(ctx),
  },
  {
    name: "web.authorize.decide",
    method: "POST",
    path: "/-/web/authorize",
    permission: null,
    package: null,
    auth: "access",
    handle: (ctx) => authorizeDecision(ctx),
  },
  {
    name: "auth.token",
    method: "POST",
    path: "/-/auth/token",
    permission: null,
    package: null,
    auth: "flow",
    handle: (ctx) => authToken(ctx),
  },
  {
    name: "oidc.exchange",
    method: "POST",
    path: `/-/npm/v1/oidc/token/exchange/package/${NAME}`,
    permission: null,
    package: "publish",
    auth: "oidc",
    handle: (ctx) => oidcExchange(ctx),
  },
  {
    name: "distTags.list",
    method: "GET",
    path: `/-/package/${NAME}/dist-tags`,
    permission: "read",
    package: "read",
    handle: (ctx, pkg) => getDistTags(ctx, pkg),
  },
  {
    name: "distTags.set",
    method: "PUT",
    path: `/-/package/${NAME}/dist-tags/:tag`,
    permission: "publish",
    package: "read",
    handle: (ctx, pkg, param) => putDistTag(ctx, pkg, param("tag")),
  },
  {
    name: "distTags.remove",
    method: "DELETE",
    path: `/-/package/${NAME}/dist-tags/:tag`,
    permission: "publish",
    package: "read",
    handle: (ctx, pkg, param) => deleteDistTag(ctx, pkg, param("tag")),
  },
  {
    name: "tarball",
    method: "GET",
    head: true,
    path: `/${NAME}/-/:filename`,
    permission: "read",
    package: "read",
    handle: (ctx, pkg, param) => tarball(ctx, pkg, param("filename")),
  },
  {
    name: "version",
    method: "GET",
    path: `/${NAME}/${VERSION}`,
    permission: "read",
    package: "read",
    handle: (ctx, pkg, param) => versionManifest(ctx, pkg, param("version")),
  },
  {
    name: "packument",
    method: "GET",
    path: `/${NAME}`,
    permission: "read",
    package: "read",
    handle: (ctx, pkg) => packument(ctx, pkg),
  },
  {
    name: "publish",
    method: "PUT",
    path: `/${NAME}`,
    permission: "publish",
    package: "publish",
    handle: (ctx, pkg) => publishPackage(ctx, pkg),
  },
];

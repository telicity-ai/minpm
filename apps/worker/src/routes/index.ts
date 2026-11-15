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
 * §4.1 MVP HTTP 라우트. 경로 규칙은 registry.npmjs.org와 같다.
 *
 *   GET    /{name}                               packument
 *   PUT    /{name}                               publish
 *   GET    /{name}/{version}                     버전 manifest
 *   GET    /@scope/name/-/name-1.0.0.tgz         tarball (unscoped: /name/-/name-1.0.0.tgz)
 *   GET    /-/package/{name}/dist-tags           dist-tag 목록
 *   PUT    /-/package/{name}/dist-tags/{tag}     dist-tag 설정
 *   DELETE /-/package/{name}/dist-tags/{tag}     dist-tag 삭제
 *
 * `minpm login` (ADR-06 §3, §6). 토큰 없이 받고 auth 상태만 다룬다. 핸들러는 패키지 데이터 포트를 받지 않는다.
 *
 *   GET    /-/web/authorize                      승인 화면 (Cloudflare Access JWT 필요)
 *   POST   /-/web/authorize                      승인·거부 (Cloudflare Access JWT 필요)
 *   POST   /-/auth/token                         일회용 code → 토큰 교환 (rate limit)
 *
 * CI OIDC 교환 (npm trusted publishing, ADR-07). 토큰 없이 받고, 게이트가 OIDC JWT를 검증한다.
 *
 *   POST   /-/npm/v1/oidc/token/exchange/package/{name}   OIDC JWT → 그 패키지 전용 publish 토큰 (rate limit)
 *
 * {name}은 `@scope%2fname`(npm 클라이언트 기본)과 `@scope/name`을 모두 받는다. 두 형태는 라우팅 전에
 * `toRoutingPath()`가 한 세그먼트(`:name`)로 합치므로 여기서는 이름 형태를 신경 쓰지 않는다.
 *
 * 이 파일은 선언만 한다. 모든 라우트는 `permission`을 반드시 적는다 (INV-4, fail-closed).
 * `permission: null`인 auth 엔드포인트는 `auth`도 적는다. 그래야 게이트가 패키지 데이터 어댑터를 만들지 않는다.
 */

/** 예약 세그먼트 `-` 하나만 제외한 경로 세그먼트. `/-/ping`, `/{name}/-/{file}`과 겹치지 않게 한다. */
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

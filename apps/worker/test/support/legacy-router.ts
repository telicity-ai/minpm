import {
  type PackageName,
  type Permission,
  parsePackageName,
  RESERVED_SEGMENT,
  splitPackagePath,
} from "@minpm/registry-core";

/**
 * 테스트 전용 오라클. Hono로 옮기기 전에 쓰던 직접 만든 라우터를 그대로 남겨 둔 것이다.
 *
 * 프로덕션 코드에서는 쓰지 않는다. `routing.differential.test.ts`가 같은 입력을 이 라우터와 실제 Hono 파이프라인에
 * 넣어 결과가 같은지 비교한다. 이 파일은 "한 번만 디코딩", 예약 세그먼트, 405 같은 규칙의 기준이므로
 * 라우팅 규칙을 일부러 바꾸는 경우가 아니면 고치지 않는다.
 *
 * §4.1 MVP HTTP 라우트. 경로 규칙은 registry.npmjs.org와 같다.
 *
 *   GET    /{name}                               packument
 *   PUT    /{name}                               publish
 *   GET    /{name}/{version}                     버전 manifest
 *   GET    /@scope/name/-/name-1.0.0.tgz         tarball (unscoped: /name/-/name-1.0.0.tgz)
 *   GET    /-/package/{name}/dist-tags           dist-tag 목록
 *   PUT    /-/package/{name}/dist-tags/{tag}     dist-tag 설정
 *   DELETE /-/package/{name}/dist-tags/{tag}     dist-tag 삭제
 *   POST   /-/npm/v1/oidc/token/exchange/package/{name}   CI OIDC 교환 (ADR-07)
 *
 * {name}은 `@scope%2fname`(npm 클라이언트 기본)과 `@scope/name`을 모두 받는다.
 *
 * 이 파일은 HTTP 메서드와 경로를 Route로 바꾸는 컨트롤러 계층이다. 패키지 이름을 어떻게 읽고 검증하는지는
 * registry-core의 도메인 규칙(`splitPackagePath`, `parsePackageName`)이 정하고, 여기서는 직접 해석하지 않는다.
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

/** 라우트별 최소 권한. null은 인증 없이 허용한다. */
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
 * 인코딩된 원본 pathname을 `/`로 나눈 뒤 각 세그먼트를 정확히 한 번만 디코딩한다.
 * 프레임워크의 암묵적 디코딩에 기대지 않아 이중 디코딩(`%252f` → `/`)이 생기지 않는다 (§4.1, §10.2).
 * 패키지 이름은 npm 이름 규칙으로 검증한다. 게시는 신규 패키지 규칙, 나머지는 기존 패키지 규칙을 쓴다.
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
  // Object.hasOwn: `__proto__` 같은 메서드 이름이 프로토타입을 집어 오지 않게 한다.
  const match = Object.hasOwn(routes, method) ? routes[method] : undefined;
  return match ? match() : { kind: "method-not-allowed", allow: Object.keys(routes) };
}

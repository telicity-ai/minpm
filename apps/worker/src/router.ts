import { type PackageName, type Permission, parsePackageName } from "@minpm/registry-core";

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
 * {name}은 `@scope%2fname`(npm 클라이언트 기본)과 `@scope/name`을 모두 받는다.
 */
export type Route =
  | { name: "ping" }
  | { name: "whoami" }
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
  return segments[0] === "-" ? matchSpecial(method, segments.slice(1)) : matchPackage(method, segments);
}

function matchSpecial(method: string, segments: string[]): MatchResult {
  const [first, ...rest] = segments;
  if (rest.length === 0 && first === "ping") {
    return byMethod(method, { GET: () => route({ name: "ping" }) });
  }
  if (rest.length === 0 && first === "whoami") {
    return byMethod(method, { GET: () => route({ name: "whoami" }) });
  }
  if (first !== "package") {
    return { kind: "not-found" };
  }
  const split = splitPackageName(rest);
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
  const split = splitPackageName(segments);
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
  if (rest.length === 1 && first !== "-") {
    return byMethod(method, {
      GET: () => withPackage(rawName, "read", (pkg) => ({ name: "version", pkg, version: first })),
    });
  }
  if (rest.length === 2 && first === "-" && second !== undefined) {
    const tarball = () => withPackage(rawName, "read", (pkg) => ({ name: "tarball", pkg, filename: second }));
    return byMethod(method, { GET: tarball, HEAD: tarball });
  }
  return { kind: "not-found" };
}

/** 디코딩된 세그먼트 앞부분에서 패키지 이름을 떼어 낸다. */
function splitPackageName(segments: string[]): { rawName: string; rest: string[] } | null {
  const [first, ...rest] = segments;
  if (first === undefined) {
    return null;
  }
  // `/@scope/name/...` 형태: scope와 name이 별도 세그먼트로 왔다.
  if (first.startsWith("@") && !first.includes("/")) {
    const [name, ...tail] = rest;
    return name === undefined ? null : { rawName: `${first}/${name}`, rest: tail };
  }
  return { rawName: first, rest };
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

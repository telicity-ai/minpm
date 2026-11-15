import { RESERVED_SEGMENT, splitPackagePath } from "@minpm/registry-core";

export type RoutingPathResult = { ok: true; path: string } | { ok: false; status: 400 | 404; reason: string };

/** `/-/package/{name}/dist-tags`에서 이름 앞에 오는 세그먼트 */
const PACKAGE_SEGMENT = "package";

/** `/-/npm/v1/oidc/token/exchange/package/{name}`(npm trusted publishing, ADR-07 §1)에서 이름 앞에 오는 세그먼트 */
const OIDC_EXCHANGE_SEGMENTS = ["npm", "v1", "oidc", "token", "exchange", "package"];

/**
 * 레지스트리 안의 인코딩된 원본 pathname을 Hono가 라우팅할 정규 경로로 바꾼다.
 *
 * 1. `/`로 나눈 각 세그먼트를 정확히 한 번만 디코딩한다 (§4.1, §10.2). 깨진 인코딩은 400, 빈 세그먼트는 404다.
 * 2. 패키지 이름 자리를 registry-core의 `splitPackagePath`로 읽어 한 세그먼트(`@scope/name`)로 합친다.
 *    `@scope%2fname`과 `@scope/name`이 같은 정규 경로가 되므로 라우트는 `/:name` 한 형태만 선언하면 된다.
 * 3. 각 세그먼트를 다시 인코딩한다. Hono가 `:name` 같은 파라미터를 디코딩하면 디코딩은 전체에서 한 번이 된다.
 *    (`%252f`는 `%2f` 리터럴이 되고 슬래시가 되지 않는다.)
 *
 * 라우팅 전에 디코딩하기 때문에 `%2d`(`-`)처럼 인코딩된 예약 세그먼트도 라우트 구조 판별을 우회하지 못한다.
 * 이름 자리가 비면(`/@scope`) 404다. 이름 검증은 하지 않는다. 검증은 라우트 선언의 `package`가 정한다.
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

/** 이름이 시작되는 위치. `/-/ping`, `/-/whoami` 같은 나머지 예약 경로에는 이름이 없다(null). */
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

/**
 * 레지스트리 URL 경로에서 패키지 이름을 다루는 규칙. 경로 형태는 registry.npmjs.org와 같다.
 *
 * 이름의 정규 형태와 검증은 `package-name.ts`가, tarball 경로 생성은 `tarball.ts`가 맡는다.
 * 경로를 읽는 쪽(라우터)과 만드는 쪽(tarball)이 같은 규칙을 쓰도록 예약 세그먼트와 분해 함수를 여기에 둔다.
 */

/**
 * 패키지 이름이 될 수 없는 예약 세그먼트. 이름 규칙상 `-`로 시작하는 이름은 없으므로 충돌하지 않는다.
 *
 *   /-/ping, /-/whoami, /-/package/{name}/dist-tags   첫 세그먼트
 *   /{name}/-/{name}-{version}.tgz                    tarball 앞 세그먼트
 */
export const RESERVED_SEGMENT = "-";

export interface PackagePathSplit {
  /** 검증 전 패키지 이름. `@acme/ui` 또는 `lodash` */
  rawName: string;
  /** 이름 뒤에 남은 세그먼트 */
  rest: string[];
}

/**
 * 디코딩된 경로 세그먼트 앞부분에서 패키지 이름을 떼어 낸다. 이름 검증은 하지 않는다.
 *
 * - `@scope%2fname` (npm 클라이언트 기본): 한 세그먼트가 `@scope/name`으로 디코딩된다.
 * - `@scope/name`: scope와 name이 별도 세그먼트로 온다.
 *
 * 이름 자리가 비어 있으면 null (`/@scope`처럼 scope만 있는 경우 포함).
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

import { describe, expect, it } from "vitest";
import { routes } from "../src/routes/index.ts";
import { matchRoute, ROUTE_PERMISSIONS } from "./support/legacy-router.ts";
import { type Outcome, probe } from "./support/probe.ts";

/**
 * Hono로 옮기기 전의 직접 만든 라우터(오라클)와 실제 파이프라인(경로 정규화 + Hono + 405 + 이름 검증)에
 * 같은 입력을 넣어 결과가 같은지 비교한다. 인코딩 관련 회귀(이중 디코딩, 예약 세그먼트 우회, 깨진 인코딩 통과)를
 * 사람이 떠올린 케이스 밖에서도 잡기 위한 테스트다. Hono를 올리거나 라우트를 바꿀 때 가장 먼저 본다.
 */

function legacy(method: string, path: string): Outcome {
  // 실제 요청처럼 URL 파서를 거친 pathname을 넘긴다.
  const match = matchRoute(method, new URL(`https://registry.test${path}`).pathname);
  switch (match.kind) {
    case "route": {
      const { name, ...rest } = match.route;
      return { kind: "route", route: { name, ...rest } };
    }
    case "bad-request":
      return { kind: "bad-request", reason: match.reason };
    default:
      return match;
  }
}

/** 키 순서와 무관하게 비교하려고 키를 정렬해 직렬화한다. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

describe("라우트 선언 ↔ 오라클", () => {
  it("라우트 이름과 필요 권한이 같다", () => {
    const declared = Object.fromEntries(routes.map((route) => [route.name, route.permission]));
    expect(declared).toEqual(ROUTE_PERMISSIONS);
  });
});

describe("차분 테스트: 오라클과 같은 결과를 낸다", () => {
  const TOKENS = [
    "-", "@acme", "@", "acme", "ui", "left-pad", "package", "dist-tags", "beta", "ping", "whoami", "1.0.0", "ui-1.0.0.tgz",
    "%2f", "%2F", "%252f", "%25", "%2e", "%2e%2e", ".", "..", "%00", "%5c", "%20", "%zz", "%", "é", "%C3%A9", "__proto__",
    "", "~", "a b", "%40acme", "%2d", "%2D", "JSONStream", "+", "%2B",
  ]; // biome-ignore format: 토큰 표
  // HEAD는 응답 본문이 없어 결과를 비교할 수 없으므로 routing.test.ts에서 따로 본다. workerd는 표준 메서드만 받는다.
  const METHODS = ["GET", "PUT", "DELETE", "POST", "OPTIONS", "PATCH"];

  /** 고정 시드 선형 합동 생성기. 실패하면 같은 입력을 다시 만들 수 있다. */
  function* randomRequests(count: number): Generator<[string, string]> {
    let seed = 20260101;
    const next = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    };
    for (let i = 0; i < count; i++) {
      let path = "";
      for (let segments = 1 + next(5); segments > 0; segments--) {
        let segment = "";
        for (let parts = 1 + next(3); parts > 0; parts--) {
          segment += TOKENS[next(TOKENS.length)];
        }
        path += `/${segment}`;
      }
      yield [METHODS[next(METHODS.length)] as string, path];
    }
  }

  it("무작위 경로 20,000개가 모두 같은 결과다", async () => {
    const mismatches: string[] = [];
    for (const [method, path] of randomRequests(20_000)) {
      const actual = await probe(method, path);
      const expected = legacy(method, path);
      if (canonical(actual) !== canonical(expected)) {
        mismatches.push(`${method} ${path}\n  오라클 ${canonical(expected)}\n  실제   ${canonical(actual)}`);
      }
    }
    expect(mismatches.slice(0, 10), `불일치 ${mismatches.length}건`).toEqual([]);
  });
});

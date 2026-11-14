import { InMemoryAuthStore } from "@minpm/protocol-tests/memory";
import type { Principal } from "@minpm/registry-core";
import { describe, expect, it } from "vitest";
import type { RequestContext } from "../src/context.ts";
import { jsonResponse } from "../src/http.ts";
import { createApp, type RouteDef } from "../src/routing/define.ts";

/**
 * INV-4 순서 계약: 인증(AuthStore) → 권한 → RequestContext(패키지 데이터) → 핸들러.
 * 소유: F3(auth). `authenticate()` 구현 후에는 아래 "닫혀 있다" 기대를 실제 인증 시나리오(401/403/200)로 바꾼다.
 */
describe("auth gate order (INV-4)", () => {
  function build() {
    const calls: { context: Principal | null | "not-called"; handler: boolean } = {
      context: "not-called",
      handler: false,
    };
    const routes: readonly RouteDef[] = [
      {
        name: "protected",
        method: "GET",
        path: "/:name",
        permission: "read",
        package: "read",
        handle: () => {
          calls.handler = true;
          return jsonResponse({});
        },
      },
    ];
    const app = createApp(
      routes,
      () => ({ tokens: new InMemoryAuthStore(), pepper: "test-pepper" }),
      (_bindings, request, principal) => {
        calls.context = principal;
        return { request, principal } as RequestContext;
      },
    );
    const fetch = (headers?: HeadersInit) =>
      app.fetch(new Request("https://registry.test/x", { headers }), {
        env: {} as Env,
        registryUrl: new URL("https://registry.test/"),
        routingPath: "/@acme%2Fui",
      });
    return { calls, fetch };
  }

  it("인증이 통과하기 전에는 RequestContext(패키지 데이터 어댑터)를 만들지 않고 핸들러도 부르지 않는다", async () => {
    const { calls, fetch } = build();
    const res = await fetch({
      authorization: "Bearer minpm_aaaaaaaaaaaaaaaa_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(calls.context).toBe("not-called");
    expect(calls.handler).toBe(false);
  });
});

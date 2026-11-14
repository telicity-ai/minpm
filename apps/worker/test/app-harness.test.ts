import { notImplemented } from "@minpm/registry-core";
import { describe, expect, it } from "vitest";
import { jsonResponse } from "../src/http.ts";
import type { RouteDef } from "../src/routing/define.ts";
import { createTestApp, principal } from "./support/app-harness.ts";

/** 공용 하네스(`support/app-harness.ts`)가 실제로 동작함을 보인다. 소유 기능이 없는 고정 테스트. */
describe("test app harness", () => {
  const echo: RouteDef = {
    name: "echo",
    method: "PUT",
    path: "/:name",
    permission: "publish",
    package: "publish",
    handle: (ctx, pkg) =>
      jsonResponse({ pkg: pkg.name, tokenId: ctx.principal?.tokenId, sameDeps: ctx.deps === harnessDeps() }),
  };
  const unimplemented: RouteDef = {
    name: "unimplemented",
    method: "GET",
    path: "/:name",
    permission: "read",
    package: "read",
    handle: () => {
      throw notImplemented("stub");
    },
  };
  let current: ReturnType<typeof createTestApp> | undefined;
  const harnessDeps = () => current?.deps;

  it("권한이 충분하면 핸들러까지 닿고 주입한 principal과 in-memory deps를 받는다", async () => {
    current = createTestApp({ principal: principal("publish"), routes: [echo] });
    const res = await current.send("PUT", "/@acme%2fui");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ pkg: "@acme/ui", tokenId: "test-publish", sameDeps: true });
  });

  it("핸들러가 던진 미구현 오류는 501로 돌아온다", async () => {
    current = createTestApp({ principal: principal("read"), routes: [unimplemented] });
    expect((await current.send("GET", "/@acme%2fui")).status).toBe(501);
  });

  it("권한이 모자라면 핸들러에 닿기 전에 403", async () => {
    current = createTestApp({ principal: principal("read"), routes: [echo] });
    expect((await current.send("PUT", "/@acme%2fui")).status).toBe(403);
  });

  it("scope 밖 패키지는 403이고 scope 안 패키지는 통과한다", async () => {
    current = createTestApp({ principal: principal("publish", ["@acme"]), routes: [echo] });
    expect((await current.send("PUT", "/@other%2fui")).status).toBe(403);
    expect((await current.send("PUT", "/@acme%2fui")).status).toBe(200);
  });

  it("실제 라우트 테이블에서도 read 토큰의 publish는 403이다", async () => {
    const app = createTestApp({ principal: principal("read") });
    expect((await app.send("PUT", "/@acme%2fui", { body: "{}" })).status).toBe(403);
  });

  it("인증을 요구하지 않는 라우트는 그대로 통과한다", async () => {
    const app = createTestApp({ principal: principal("read") });
    expect((await app.send("GET", "/-/ping")).status).toBe(200);
  });
});

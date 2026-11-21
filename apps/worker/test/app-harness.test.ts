import { notImplemented } from "@minpm/registry-core";
import { describe, expect, it } from "vitest";
import { jsonResponse } from "../src/http.ts";
import type { RouteDef } from "../src/routing/define.ts";
import { createTestApp, principal } from "./support/app-harness.ts";

/** Shows that the shared harness (`support/app-harness.ts`) actually works. A fixed test that owns no feature. */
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

  it("reaches the handler and receives the injected principal and in-memory deps when permission is sufficient", async () => {
    current = createTestApp({ principal: principal("publish"), routes: [echo] });
    const res = await current.send("PUT", "/@acme%2fui");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ pkg: "@acme/ui", tokenId: "test-publish", sameDeps: true });
  });

  it("returns 501 for a not-implemented error thrown by the handler", async () => {
    current = createTestApp({ principal: principal("read"), routes: [unimplemented] });
    expect((await current.send("GET", "/@acme%2fui")).status).toBe(501);
  });

  it("returns 403 before reaching the handler when permission is insufficient", async () => {
    current = createTestApp({ principal: principal("read"), routes: [echo] });
    expect((await current.send("PUT", "/@acme%2fui")).status).toBe(403);
  });

  it("returns 403 for a package outside the scope and passes one inside it", async () => {
    current = createTestApp({ principal: principal("publish", ["@acme"]), routes: [echo] });
    expect((await current.send("PUT", "/@other%2fui")).status).toBe(403);
    expect((await current.send("PUT", "/@acme%2fui")).status).toBe(200);
  });

  it("publish with a read token is 403 on the real route table too", async () => {
    const app = createTestApp({ principal: principal("read") });
    expect((await app.send("PUT", "/@acme%2fui", { body: "{}" })).status).toBe(403);
  });

  it("a route that does not require authentication passes through", async () => {
    const app = createTestApp({ principal: principal("read") });
    expect((await app.send("GET", "/-/ping")).status).toBe(200);
  });
});

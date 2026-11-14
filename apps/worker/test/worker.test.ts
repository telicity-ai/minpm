import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { handleRequest } from "../src/app.ts";
import { createAuthApp } from "./support/auth-fixture.ts";

const BASE = "https://registry.test";

describe("worker", () => {
  it("GET /-/ping은 인증 없이 200과 JSON을 돌려준다", async () => {
    const res = await exports.default.fetch(`${BASE}/-/ping`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toEqual({});
  });

  it.each([
    ["GET", "/@acme%2fui"],
    ["GET", "/@acme/ui/-/ui-1.0.0.tgz"],
    ["PUT", "/@acme%2fui"],
    ["GET", "/-/package/@acme%2fui/dist-tags"],
    ["GET", "/-/whoami"],
  ])("토큰이 없으면 보호 라우트 %s %s는 401", async (method, path) => {
    const res = await exports.default.fetch(`${BASE}${path}`, { method });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/^Bearer/);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it.each(["Bearer not-a-token", "Basic abc"])("형식이 틀린 Authorization(%s)은 401", async (authorization) => {
    const res = await exports.default.fetch(`${BASE}/-/whoami`, { headers: { authorization } });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/^Bearer/);
  });

  it("npm 이름 규칙에 맞지 않는 이름은 토큰 없이도 400", async () => {
    const res = await exports.default.fetch(`${BASE}/@acme%2f.hidden`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: expect.stringMatching(/invalid package name/) });
  });

  it("알 수 없는 경로는 404", async () => {
    const res = await exports.default.fetch(`${BASE}/-/v1/search`);
    expect(res.status).toBe(404);
  });

  it("허용되지 않은 메서드는 405와 Allow 헤더", async () => {
    const res = await exports.default.fetch(`${BASE}/-/ping`, { method: "POST" });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET");
  });
});

describe("실제 라우트 테이블의 인증 게이트", () => {
  it("read 토큰으로 publish하면 403", async () => {
    const app = createAuthApp();
    const { token } = await app.issueToken({ permission: "read" });
    const res = await app.send("PUT", "/@acme%2fui", { token });
    expect(res.status).toBe(403);
    expect(app.contexts).toEqual([]);
  });

  it("유효한 토큰으로 GET /-/whoami는 200", async () => {
    const app = createAuthApp();
    const { token } = await app.issueToken({ permission: "read", label: "ci" });
    const res = await app.send("GET", "/-/whoami", { token });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ username: "ci" });
  });
});

describe("REGISTRY_URL", () => {
  const withRegistryUrl = (url: string): Env => ({ ...env, REGISTRY_URL: url });

  it("하위 경로를 지정하면 그 아래에서만 응답한다", async () => {
    const configured = withRegistryUrl("https://example.com/npm/");
    expect((await handleRequest(new Request("https://example.com/npm/-/ping"), configured)).status).toBe(200);
    expect((await handleRequest(new Request("https://example.com/-/ping"), configured)).status).toBe(404);
  });

  it("설정이 잘못되면 ping도 500으로 드러낸다", async () => {
    const res = await handleRequest(new Request(`${BASE}/-/ping`), withRegistryUrl("npm.example.com"));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: expect.stringMatching(/REGISTRY_URL/) });
  });
});

import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { handleRequest } from "../src/app.ts";
import { createAuthApp } from "./support/auth-fixture.ts";

const BASE = "https://registry.test";

describe("worker", () => {
  it("GET /-/ping returns 200 and JSON without authentication", async () => {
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
  ])("protected route %s %s is 401 without a token", async (method, path) => {
    const res = await exports.default.fetch(`${BASE}${path}`, { method });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/^Bearer/);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it.each(["Bearer not-a-token", "Basic abc"])("a malformed Authorization (%s) is 401", async (authorization) => {
    const res = await exports.default.fetch(`${BASE}/-/whoami`, { headers: { authorization } });
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toMatch(/^Bearer/);
  });

  it("a name that fails npm name rules is 400 even without a token", async () => {
    const res = await exports.default.fetch(`${BASE}/@acme%2f.hidden`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: expect.stringMatching(/invalid package name/) });
  });

  it("an unknown path is 404", async () => {
    const res = await exports.default.fetch(`${BASE}/-/v1/search`);
    expect(res.status).toBe(404);
  });

  it("a disallowed method is 405 with an Allow header", async () => {
    const res = await exports.default.fetch(`${BASE}/-/ping`, { method: "POST" });
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET");
  });
});

describe("auth gate on the real route table", () => {
  it("publish with a read token is 403", async () => {
    const app = createAuthApp();
    const { token } = await app.issueToken({ permission: "read" });
    const res = await app.send("PUT", "/@acme%2fui", { token });
    expect(res.status).toBe(403);
    expect(app.contexts).toEqual([]);
  });

  it("GET /-/whoami is 200 with a valid token", async () => {
    const app = createAuthApp();
    const { token } = await app.issueToken({ permission: "read", label: "ci" });
    const res = await app.send("GET", "/-/whoami", { token });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ username: "ci" });
  });
});

describe("REGISTRY_URL", () => {
  const withRegistryUrl = (url: string): Env => ({ ...env, REGISTRY_URL: url });

  it("with a subpath configured, it responds only under that path", async () => {
    const configured = withRegistryUrl("https://example.com/npm/");
    expect((await handleRequest(new Request("https://example.com/npm/-/ping"), configured)).status).toBe(200);
    expect((await handleRequest(new Request("https://example.com/-/ping"), configured)).status).toBe(404);
  });

  it("a bad config makes ping return 500 too", async () => {
    const res = await handleRequest(new Request(`${BASE}/-/ping`), withRegistryUrl("npm.example.com"));
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: expect.stringMatching(/REGISTRY_URL/) });
  });
});

import { generateToken, type Principal } from "@minpm/registry-core";
import { describe, expect, it, vi } from "vitest";
import { jsonResponse } from "../src/http.ts";
import type { RouteDef } from "../src/routing/define.ts";
import { createAuthApp } from "./support/auth-fixture.ts";

/**
 * INV-4 order contract: name validation (400) → authentication (401, reads only AuthStore) → permission and scope (403) → RequestContext (package data) → handler.
 * On 401, 403, and 400, `makeContext` (building package-data adapters) and the handler are not called.
 */
describe("auth gate order (INV-4)", () => {
  function build(options: Parameters<typeof createAuthApp>[0] = {}) {
    const handled: string[] = [];
    const record = (name: string): Response => {
      handled.push(name);
      return jsonResponse({ ok: name });
    };
    const routes: readonly RouteDef[] = [
      {
        name: "read",
        method: "GET",
        path: "/:name",
        permission: "read",
        package: "read",
        handle: () => record("read"),
      },
      {
        name: "publish",
        method: "PUT",
        path: "/:name",
        permission: "publish",
        package: "publish",
        handle: () => record("publish"),
      },
      { name: "open", method: "GET", path: "/-/open", permission: null, package: null, handle: () => record("open") },
    ];
    return { handled, app: createAuthApp({ ...options, routes }) };
  }

  const PATH = "/@acme%2fui";

  describe("401: authentication failure", () => {
    async function failures() {
      const { app, handled } = build();
      const valid = await app.issueToken({ permission: "read" });
      const unknown = await generateToken("test-pepper");
      const wrongSecret = `${valid.token.slice(0, -1)}${valid.token.endsWith("A") ? "B" : "A"}`;
      const expired = await app.issueToken({ permission: "read", expiresAt: new Date(app.now.getTime() - 1000) });
      const revoked = await app.issueToken({ permission: "read", revokedAt: new Date(app.now.getTime() - 1000) });
      const cases: [string, { token?: string; headers?: Record<string, string> }][] = [
        ["missing header", {}],
        ["malformed", { token: "not-a-token" }],
        ["unknown id", { token: unknown.token }],
        ["secret mismatch", { token: wrongSecret }],
        ["expired", { token: expired.token }],
        ["revoked", { token: revoked.token }],
      ];
      return { app, handled, cases };
    }

    it("all six failure cases return 401, WWW-Authenticate, and no-store, and do not reach the context or handler", async () => {
      const { app, handled, cases } = await failures();
      for (const [label, init] of cases) {
        const res = await app.send("GET", PATH, init);
        expect(res.status, label).toBe(401);
        expect(res.headers.get("www-authenticate"), label).toMatch(/^Bearer/);
        expect(res.headers.get("cache-control"), label).toBe("private, no-store");
      }
      expect(app.contexts).toEqual([]);
      expect(handled).toEqual([]);
    });

    it("does not distinguish failure reasons: the six responses share status, body, and www-authenticate", async () => {
      const { app, cases } = await failures();
      const seen = new Set<string>();
      for (const [, init] of cases) {
        const res = await app.send("GET", PATH, init);
        seen.add(JSON.stringify([res.status, await res.text(), res.headers.get("www-authenticate")]));
      }
      expect(seen.size).toBe(1);
    });
  });

  describe("403: insufficient permission or scope", () => {
    it("calling a publish route with a read token is 403 and does not reach the context or handler", async () => {
      const { app, handled } = build();
      const { token } = await app.issueToken({ permission: "read" });
      const res = await app.send("PUT", PATH, { token });
      expect(res.status).toBe(403);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(app.contexts).toEqual([]);
      expect(handled).toEqual([]);
    });

    it("a package outside the scope allowlist is 403 and does not reach the context or handler", async () => {
      const { app, handled } = build();
      const { token } = await app.issueToken({ permission: "read", packageScopes: ["@acme"] });
      const res = await app.send("GET", "/@other%2fui", { token });
      expect(res.status).toBe(403);
      expect(app.contexts).toEqual([]);
      expect(handled).toEqual([]);
    });
  });

  it("a valid token creates the context exactly once with that principal and calls the handler", async () => {
    const { app, handled } = build();
    const { token, publicId } = await app.issueToken({
      permission: "publish",
      packageScopes: ["@acme"],
      label: "release-bot",
    });
    const res = await app.send("PUT", PATH, { token });
    expect(res.status).toBe(200);
    expect(handled).toEqual(["publish"]);
    const expected: Principal = {
      tokenId: publicId,
      label: "release-bot",
      scopes: { permission: "publish", grants: { scopes: ["@acme"], packages: [] } },
    };
    expect(app.contexts).toEqual([expected]);
  });

  it("a bad name is 400 even without a token and does not build auth dependencies (name validation comes before authentication)", async () => {
    const { app, handled } = build();
    const res = await app.send("GET", "/@acme%2f.hidden");
    expect(res.status).toBe(400);
    expect(app.authCalls.count).toBe(0);
    expect(app.contexts).toEqual([]);
    expect(handled).toEqual([]);
  });

  it("a route with null permission does not build auth dependencies and passes with a null principal", async () => {
    const { app, handled } = build();
    const res = await app.send("GET", "/-/open");
    expect(res.status).toBe(200);
    expect(app.authCalls.count).toBe(0);
    expect(app.contexts).toEqual([null]);
    expect(handled).toEqual(["open"]);
  });

  it("if the token store throws, it closes with 500 (fail-closed), does not reach the context or handler, and the body has no token", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const { app, handled } = build({
        tokens: {
          findTokenByPublicId: async () => {
            throw new Error("store down");
          },
          insertToken: async () => {},
          saveAuthCode: async () => {},
          takeAuthCode: async () => null,
          findTrustedPublishers: async () => [],
          useOidcJti: async () => false,
          purgeExpiredOidcTokens: async () => 0,
        },
      });
      const { token } = await generateToken("test-pepper");
      const res = await app.send("GET", PATH, { token });
      expect(res.status).toBe(500);
      const text = await res.text();
      expect(text).not.toContain(token);
      expect(text).not.toContain("store down");
      expect(app.contexts).toEqual([]);
      expect(handled).toEqual([]);
    } finally {
      consoleError.mockRestore();
    }
  });
});

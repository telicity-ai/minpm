import { generateToken, type Principal } from "@minpm/registry-core";
import { describe, expect, it, vi } from "vitest";
import { jsonResponse } from "../src/http.ts";
import type { RouteDef } from "../src/routing/define.ts";
import { createAuthApp } from "./support/auth-fixture.ts";

/**
 * INV-4 순서 계약: 이름 검증(400) → 인증(401, AuthStore만 읽음) → 권한·scope(403) → RequestContext(패키지 데이터) → 핸들러.
 * 401·403·400에서는 `makeContext`(패키지 데이터 어댑터 생성)와 핸들러가 불리지 않는다.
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

  describe("401: 인증 실패", () => {
    async function failures() {
      const { app, handled } = build();
      const valid = await app.issueToken({ permission: "read" });
      const unknown = await generateToken("test-pepper");
      const wrongSecret = `${valid.token.slice(0, -1)}${valid.token.endsWith("A") ? "B" : "A"}`;
      const expired = await app.issueToken({ permission: "read", expiresAt: new Date(app.now.getTime() - 1000) });
      const revoked = await app.issueToken({ permission: "read", revokedAt: new Date(app.now.getTime() - 1000) });
      const cases: [string, { token?: string; headers?: Record<string, string> }][] = [
        ["헤더 없음", {}],
        ["형식 오류", { token: "not-a-token" }],
        ["모르는 id", { token: unknown.token }],
        ["secret 불일치", { token: wrongSecret }],
        ["만료", { token: expired.token }],
        ["회수", { token: revoked.token }],
      ];
      return { app, handled, cases };
    }

    it("여섯 실패 경우 모두 401과 WWW-Authenticate, no-store를 돌려주고 컨텍스트·핸들러에 닿지 않는다", async () => {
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

    it("실패 이유를 구분하지 않는다: 여섯 응답의 status·본문·www-authenticate가 같다", async () => {
      const { app, cases } = await failures();
      const seen = new Set<string>();
      for (const [, init] of cases) {
        const res = await app.send("GET", PATH, init);
        seen.add(JSON.stringify([res.status, await res.text(), res.headers.get("www-authenticate")]));
      }
      expect(seen.size).toBe(1);
    });
  });

  describe("403: 권한·scope 부족", () => {
    it("read 토큰으로 publish 권한 라우트를 호출하면 403이고 컨텍스트·핸들러에 닿지 않는다", async () => {
      const { app, handled } = build();
      const { token } = await app.issueToken({ permission: "read" });
      const res = await app.send("PUT", PATH, { token });
      expect(res.status).toBe(403);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(app.contexts).toEqual([]);
      expect(handled).toEqual([]);
    });

    it("scope allowlist 밖의 패키지는 403이고 컨텍스트·핸들러에 닿지 않는다", async () => {
      const { app, handled } = build();
      const { token } = await app.issueToken({ permission: "read", packageScopes: ["@acme"] });
      const res = await app.send("GET", "/@other%2fui", { token });
      expect(res.status).toBe(403);
      expect(app.contexts).toEqual([]);
      expect(handled).toEqual([]);
    });
  });

  it("유효한 토큰이면 그 principal로 컨텍스트를 정확히 1회 만들고 핸들러를 부른다", async () => {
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

  it("이름이 잘못되면 토큰 없이도 400이고 인증 의존성을 만들지 않는다 (이름 검증이 인증보다 먼저)", async () => {
    const { app, handled } = build();
    const res = await app.send("GET", "/@acme%2f.hidden");
    expect(res.status).toBe(400);
    expect(app.authCalls.count).toBe(0);
    expect(app.contexts).toEqual([]);
    expect(handled).toEqual([]);
  });

  it("permission이 null인 라우트는 인증 의존성을 만들지 않고 principal null로 통과한다", async () => {
    const { app, handled } = build();
    const res = await app.send("GET", "/-/open");
    expect(res.status).toBe(200);
    expect(app.authCalls.count).toBe(0);
    expect(app.contexts).toEqual([null]);
    expect(handled).toEqual(["open"]);
  });

  it("토큰 저장소가 던지면 500으로 닫히고(fail-closed) 컨텍스트·핸들러에 닿지 않으며 본문에 토큰이 없다", async () => {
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

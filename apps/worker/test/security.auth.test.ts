import { describe, expect, it } from "vitest";
import { createAuthApp } from "./support/auth-fixture.ts";

/** 권한 매트릭스 (§10.2, NFR-03). 실제 라우트 테이블과 in-memory 토큰 저장소로 게이트를 검사한다. */
describe("access control (INV-4)", () => {
  /** 게이트를 통과했는지: 401·403이 아니고 `makeContext`가 그 principal로 1회 불렸다. 핸들러 구현 상태에는 의존하지 않는다. */
  function expectPassed(res: Response, app: ReturnType<typeof createAuthApp>, publicId: string): void {
    expect([401, 403]).not.toContain(res.status);
    expect(app.contexts).toHaveLength(1);
    expect(app.contexts[0]?.tokenId).toBe(publicId);
  }

  it("토큰 누락 시 packument·version·tarball을 모두 401로 차단한다", async () => {
    const app = createAuthApp();
    for (const [method, path] of [
      ["GET", "/@acme%2fui"],
      ["GET", "/@acme%2fui/1.0.0"],
      ["GET", "/@acme/ui/-/ui-1.0.0.tgz"],
      ["HEAD", "/@acme/ui/-/ui-1.0.0.tgz"],
    ] as const) {
      const res = await app.send(method, path);
      expect(res.status, `${method} ${path}`).toBe(401);
    }
    expect(app.contexts).toEqual([]);
  });

  it("만료된 토큰을 거부한다", async () => {
    const now = new Date("2026-03-01T00:00:00.000Z");
    const past = await createAuthApp({ now });
    const expired = await past.issueToken({ permission: "read", expiresAt: new Date(now.getTime() - 60_000) });
    expect((await past.send("GET", "/@acme%2fui", { token: expired.token })).status).toBe(401);

    const boundary = await past.issueToken({ permission: "read", expiresAt: new Date(now.getTime()) });
    expect((await past.send("GET", "/@acme%2fui", { token: boundary.token })).status).toBe(401);
    expect(past.contexts).toEqual([]);

    const justBefore = await past.issueToken({ permission: "read", expiresAt: new Date(now.getTime() + 1) });
    const res = await past.send("GET", "/@acme%2fui", { token: justBefore.token });
    expectPassed(res, past, justBefore.publicId);
  });

  it("회수된 토큰은 즉시 거부한다", async () => {
    const app = createAuthApp();
    const { token, publicId, record } = await app.issueToken({ permission: "read" });
    expectPassed(await app.send("GET", "/@acme%2fui", { token }), app, publicId);

    await app.store.add({ ...record, revokedAt: app.now });
    const res = await app.send("GET", "/@acme%2fui", { token });
    expect(res.status).toBe(401);
    expect(app.contexts).toHaveLength(1);
  });

  it("read 토큰으로 publish·dist-tag 변경을 거부한다", async () => {
    const app = createAuthApp();
    const { token, publicId } = await app.issueToken({ permission: "read" });
    for (const [method, path] of [
      ["PUT", "/@acme%2fui"],
      ["PUT", "/-/package/@acme%2fui/dist-tags/latest"],
      ["DELETE", "/-/package/@acme%2fui/dist-tags/latest"],
    ] as const) {
      const res = await app.send(method, path, { token });
      expect(res.status, `${method} ${path}`).toBe(403);
    }
    expect(app.contexts).toEqual([]);

    expectPassed(await app.send("GET", "/-/package/@acme%2fui/dist-tags", { token }), app, publicId);
  });

  it("package scope allowlist 밖의 패키지를 거부한다", async () => {
    const app = createAuthApp();
    const { token, publicId } = await app.issueToken({ permission: "read", packageScopes: ["@acme"] });
    for (const path of ["/@other%2fui", "/left-pad"]) {
      const res = await app.send("GET", path, { token });
      expect(res.status, path).toBe(403);
    }
    expect(app.contexts).toEqual([]);

    expectPassed(await app.send("GET", "/@acme%2fui", { token }), app, publicId);
  });
});

describe("GET /-/whoami", () => {
  it("유효한 토큰이면 label을 username으로 돌려주고 no-store다", async () => {
    const app = createAuthApp();
    const { token } = await app.issueToken({ permission: "read", label: "ci-bot" });
    const res = await app.send("GET", "/-/whoami", { token });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toEqual({ username: "ci-bot" });
  });

  it("label이 없으면 토큰 공개 id를 username으로 쓰고 응답에 토큰 원문·해시가 없다", async () => {
    const app = createAuthApp();
    const { token, publicId, record } = await app.issueToken({ permission: "read", label: null });
    const res = await app.send("GET", "/-/whoami", { token });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ username: publicId });
    expect(text).not.toContain(token);
    expect(text).not.toContain(record.tokenHash);
    expect([...res.headers.values()].join("\n")).not.toContain(token);
  });

  it("토큰이 없으면 401", async () => {
    const app = createAuthApp();
    const res = await app.send("GET", "/-/whoami");
    expect(res.status).toBe(401);
    expect(app.contexts).toEqual([]);
  });
});

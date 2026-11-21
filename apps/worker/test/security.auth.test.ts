import { describe, expect, it } from "vitest";
import { createAuthApp } from "./support/auth-fixture.ts";

/** Permission matrix (§10.2, NFR-03). Checks the gate with the real route table and an in-memory token store. */
describe("access control (INV-4)", () => {
  /** Whether the gate was passed: not 401 or 403, and `makeContext` was called once with that principal. Does not depend on the handler's implementation status. */
  function expectPassed(res: Response, app: ReturnType<typeof createAuthApp>, publicId: string): void {
    expect([401, 403]).not.toContain(res.status);
    expect(app.contexts).toHaveLength(1);
    expect(app.contexts[0]?.tokenId).toBe(publicId);
  }

  it("blocks packument, version, and tarball with 401 when the token is missing", async () => {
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

  it("rejects an expired token", async () => {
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

  it("rejects a revoked token immediately", async () => {
    const app = createAuthApp();
    const { token, publicId, record } = await app.issueToken({ permission: "read" });
    expectPassed(await app.send("GET", "/@acme%2fui", { token }), app, publicId);

    await app.store.add({ ...record, revokedAt: app.now });
    const res = await app.send("GET", "/@acme%2fui", { token });
    expect(res.status).toBe(401);
    expect(app.contexts).toHaveLength(1);
  });

  it("rejects publish and dist-tag changes with a read token", async () => {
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

  it("rejects a package outside the package scope allowlist", async () => {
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
  it("with a valid token, returns the label as username and no-store", async () => {
    const app = createAuthApp();
    const { token } = await app.issueToken({ permission: "read", label: "ci-bot" });
    const res = await app.send("GET", "/-/whoami", { token });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toEqual({ username: "ci-bot" });
  });

  it("when label is missing, uses the token public id as username and the response has no token plaintext or hash", async () => {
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

  it("is 401 without a token", async () => {
    const app = createAuthApp();
    const res = await app.send("GET", "/-/whoami");
    expect(res.status).toBe(401);
    expect(app.contexts).toEqual([]);
  });
});

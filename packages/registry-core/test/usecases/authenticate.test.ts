import type { TokenRecord } from "@minpm/storage-ports";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateToken } from "../../src/domain/token.ts";
import { authenticate } from "../../src/usecases/authenticate.ts";
import { createMemoryAuthDeps } from "../support.ts";

const NOW = new Date("2026-06-01T00:00:00.000Z");
const FUTURE = new Date("2026-07-01T00:00:00.000Z");

async function seed(
  deps: ReturnType<typeof createMemoryAuthDeps>,
  overrides: Partial<TokenRecord> = {},
  pepper = "test-pepper",
) {
  const generated = await generateToken(pepper);
  await deps.tokens.add({
    publicId: generated.publicId,
    tokenHash: generated.tokenHash,
    label: "ci",
    subject: null,
    issuedVia: "cli",
    permission: "publish",
    grants: null,
    createdAt: new Date("2026-05-01T00:00:00.000Z"),
    expiresAt: FUTURE,
    revokedAt: null,
    ...overrides,
  });
  return generated;
}

function withNow(deps: ReturnType<typeof createMemoryAuthDeps>, now = NOW) {
  deps.now = () => now;
  return deps;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("authenticate", () => {
  it("returns a principal for a valid token", async () => {
    const deps = withNow(createMemoryAuthDeps());
    const { token, publicId } = await seed(deps);
    expect(await authenticate(deps, `Bearer ${token}`)).toEqual({
      ok: true,
      principal: { tokenId: publicId, label: "ci", scopes: { permission: "publish" } },
    });
  });

  it("keeps grants as given when they are present", async () => {
    const deps = withNow(createMemoryAuthDeps());
    const grants = { scopes: ["@acme", "@beta"], packages: ["@gamma/x"] };
    const { token } = await seed(deps, { grants, permission: "read", label: null });
    const result = await authenticate(deps, `Bearer ${token}`);
    expect(result).toMatchObject({ ok: true, principal: { label: null, scopes: { permission: "read", grants } } });
  });

  it("keeps empty grants as given (they are not rewritten to unrestricted)", async () => {
    const deps = withNow(createMemoryAuthDeps());
    const { token } = await seed(deps, { grants: { scopes: [], packages: [] } });
    const result = await authenticate(deps, `Bearer ${token}`);
    expect(result).toMatchObject({ ok: true, principal: { scopes: { grants: { scopes: [], packages: [] } } } });
  });

  it("when grants is null the key itself is absent", async () => {
    const deps = withNow(createMemoryAuthDeps());
    const { token } = await seed(deps);
    const result = await authenticate(deps, `Bearer ${token}`);
    expect(result.ok && "grants" in result.principal.scopes).toBe(false);
  });

  it("the principal does not carry the hash or the secret", async () => {
    const deps = withNow(createMemoryAuthDeps());
    const { token, tokenHash } = await seed(deps);
    const serialized = JSON.stringify(await authenticate(deps, `Bearer ${token}`));
    expect(serialized).not.toContain(tokenHash);
    expect(serialized).not.toContain(token.split("_")[2] ?? "");
  });

  it("does not distinguish failure reasons", async () => {
    const deps = withNow(createMemoryAuthDeps());
    const valid = await seed(deps);
    const expired = await seed(deps, { expiresAt: new Date(NOW.getTime() - 1) });
    const expiresNow = await seed(deps, { expiresAt: NOW });
    const revoked = await seed(deps, { revokedAt: new Date("2026-05-15T00:00:00.000Z") });
    const unknown = await generateToken("test-pepper");
    const [id, secret] = [valid.token.split("_")[1] as string, valid.token.split("_")[2] as string];
    const wrongSecret = `minpm_${id}_${secret.split("").reverse().join("")}`;

    const results = await Promise.all([
      authenticate(deps, null),
      authenticate(deps, "Bearer garbage"),
      authenticate(deps, `Bearer ${unknown.token}`),
      authenticate(deps, `Bearer ${wrongSecret}`),
      authenticate(deps, `Bearer ${expired.token}`),
      authenticate(deps, `Bearer ${expiresNow.token}`),
      authenticate(deps, `Bearer ${revoked.token}`),
    ]);
    for (const result of results) {
      expect(result).toEqual({ ok: false });
    }
  });

  it("allows a token until just before expiry", async () => {
    const deps = withNow(createMemoryAuthDeps());
    const { token } = await seed(deps, { expiresAt: new Date(NOW.getTime() + 1) });
    expect((await authenticate(deps, `Bearer ${token}`)).ok).toBe(true);
  });

  it("rejects a token made with a different pepper", async () => {
    const deps = withNow(createMemoryAuthDeps("server-pepper"));
    const { token } = await seed(deps, {}, "other-pepper");
    expect(await authenticate(deps, `Bearer ${token}`)).toEqual({ ok: false });
  });

  it("does not query the store when the format is wrong", async () => {
    const deps = withNow(createMemoryAuthDeps());
    const spy = vi.spyOn(deps.tokens, "findTokenByPublicId");
    await authenticate(deps, null);
    await authenticate(deps, "Bearer nope");
    await authenticate(deps, "Basic abc");
    expect(spy).not.toHaveBeenCalled();
  });

  it("does not skip the hash computation for an unknown id", async () => {
    const deps = withNow(createMemoryAuthDeps());
    const unknown = await generateToken("test-pepper");
    const sign = vi.spyOn(crypto.subtle, "sign");
    expect(await authenticate(deps, `Bearer ${unknown.token}`)).toEqual({ ok: false });
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it("rejects with the store's error unchanged", async () => {
    const deps = withNow(createMemoryAuthDeps());
    vi.spyOn(deps.tokens, "findTokenByPublicId").mockRejectedValue(new Error("d1 down"));
    const { token } = await generateToken("test-pepper");
    await expect(authenticate(deps, `Bearer ${token}`)).rejects.toThrow("d1 down");
  });
});

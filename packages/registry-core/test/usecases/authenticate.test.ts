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
  it("유효한 토큰이면 principal을 돌려준다", async () => {
    const deps = withNow(createMemoryAuthDeps());
    const { token, publicId } = await seed(deps);
    expect(await authenticate(deps, `Bearer ${token}`)).toEqual({
      ok: true,
      principal: { tokenId: publicId, label: "ci", scopes: { permission: "publish" } },
    });
  });

  it("grants가 있으면 그대로 담는다", async () => {
    const deps = withNow(createMemoryAuthDeps());
    const grants = { scopes: ["@acme", "@beta"], packages: ["@gamma/x"] };
    const { token } = await seed(deps, { grants, permission: "read", label: null });
    const result = await authenticate(deps, `Bearer ${token}`);
    expect(result).toMatchObject({ ok: true, principal: { label: null, scopes: { permission: "read", grants } } });
  });

  it("빈 grants도 그대로 담는다 (제한 없음으로 바뀌지 않는다)", async () => {
    const deps = withNow(createMemoryAuthDeps());
    const { token } = await seed(deps, { grants: { scopes: [], packages: [] } });
    const result = await authenticate(deps, `Bearer ${token}`);
    expect(result).toMatchObject({ ok: true, principal: { scopes: { grants: { scopes: [], packages: [] } } } });
  });

  it("grants가 null이면 키 자체가 없다", async () => {
    const deps = withNow(createMemoryAuthDeps());
    const { token } = await seed(deps);
    const result = await authenticate(deps, `Bearer ${token}`);
    expect(result.ok && "grants" in result.principal.scopes).toBe(false);
  });

  it("principal에 해시나 secret을 담지 않는다", async () => {
    const deps = withNow(createMemoryAuthDeps());
    const { token, tokenHash } = await seed(deps);
    const serialized = JSON.stringify(await authenticate(deps, `Bearer ${token}`));
    expect(serialized).not.toContain(tokenHash);
    expect(serialized).not.toContain(token.split("_")[2] ?? "");
  });

  it("실패 이유를 구분하지 않는다", async () => {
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

  it("만료 직전까지는 허용한다", async () => {
    const deps = withNow(createMemoryAuthDeps());
    const { token } = await seed(deps, { expiresAt: new Date(NOW.getTime() + 1) });
    expect((await authenticate(deps, `Bearer ${token}`)).ok).toBe(true);
  });

  it("다른 pepper로 만든 토큰은 거부한다", async () => {
    const deps = withNow(createMemoryAuthDeps("server-pepper"));
    const { token } = await seed(deps, {}, "other-pepper");
    expect(await authenticate(deps, `Bearer ${token}`)).toEqual({ ok: false });
  });

  it("형식이 틀리면 저장소를 조회하지 않는다", async () => {
    const deps = withNow(createMemoryAuthDeps());
    const spy = vi.spyOn(deps.tokens, "findTokenByPublicId");
    await authenticate(deps, null);
    await authenticate(deps, "Bearer nope");
    await authenticate(deps, "Basic abc");
    expect(spy).not.toHaveBeenCalled();
  });

  it("모르는 id여도 해시 계산을 건너뛰지 않는다", async () => {
    const deps = withNow(createMemoryAuthDeps());
    const unknown = await generateToken("test-pepper");
    const sign = vi.spyOn(crypto.subtle, "sign");
    expect(await authenticate(deps, `Bearer ${unknown.token}`)).toEqual({ ok: false });
    expect(sign).toHaveBeenCalledTimes(1);
  });

  it("저장소가 던지면 그대로 reject한다", async () => {
    const deps = withNow(createMemoryAuthDeps());
    vi.spyOn(deps.tokens, "findTokenByPublicId").mockRejectedValue(new Error("d1 down"));
    const { token } = await generateToken("test-pepper");
    await expect(authenticate(deps, `Bearer ${token}`)).rejects.toThrow("d1 down");
  });
});

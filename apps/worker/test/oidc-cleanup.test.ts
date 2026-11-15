import { env } from "cloudflare:workers";
import { D1AuthStore } from "@minpm/metadata-d1";
import { sampleTokenRecord } from "@minpm/protocol-tests/contract";
import { OIDC_TOKEN_RETENTION_MS } from "@minpm/registry-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { purgeExpiredOidcTokens } from "../src/oidc-cleanup.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("cron: 만료된 OIDC 교환 토큰 정리 (ADR-07 §9)", () => {
  it("만료 후 보존 기간이 지난 oidc 토큰만 지운다", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const now = new Date("2031-06-01T00:00:00.000Z");
    const store = new D1AuthStore(env.DB);
    const old = sampleTokenRecord({
      issuedVia: "oidc",
      expiresAt: new Date(now.getTime() - OIDC_TOKEN_RETENTION_MS - 1),
    });
    const recent = sampleTokenRecord({ issuedVia: "oidc", expiresAt: new Date(now.getTime() - 60_000) });
    const operator = sampleTokenRecord({
      issuedVia: "cli",
      expiresAt: new Date(now.getTime() - OIDC_TOKEN_RETENTION_MS - 1),
    });
    for (const record of [old, recent, operator]) await store.insertToken(record);

    await purgeExpiredOidcTokens(env, now);

    expect(await store.findTokenByPublicId(old.publicId)).toBeNull();
    expect(await store.findTokenByPublicId(recent.publicId)).not.toBeNull();
    expect(await store.findTokenByPublicId(operator.publicId)).not.toBeNull();
  });

  it("저장소 오류는 던지지 않고 로그만 남긴다", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = { ...env, DB: undefined } as unknown as Env;
    await expect(purgeExpiredOidcTokens(broken)).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
  });
});

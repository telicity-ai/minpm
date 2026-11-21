import { env } from "cloudflare:workers";
import { D1AuthStore } from "@minpm/metadata-d1";
import { sampleTokenRecord } from "@minpm/protocol-tests/contract";
import { OIDC_TOKEN_RETENTION_MS } from "@minpm/registry-core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { purgeExpiredOidcTokens } from "../src/oidc-cleanup.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("cron: purge expired OIDC exchange tokens (ADR-07 §9)", () => {
  it("deletes only oidc tokens past the retention period after expiry", async () => {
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

  it("logs a store error instead of throwing", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const broken = { ...env, DB: undefined } as unknown as Env;
    await expect(purgeExpiredOidcTokens(broken)).resolves.toBeUndefined();
    expect(error).toHaveBeenCalled();
  });
});

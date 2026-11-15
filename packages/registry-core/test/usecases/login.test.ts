import { describe, expect, it } from "vitest";
import { AUTH_CODE_TTL_MS, TOKEN_TTL_DAYS } from "../../src/domain/limits.ts";
import { type AuthorizeRequest, createLoginRequest } from "../../src/domain/login.ts";
import { authenticate } from "../../src/usecases/authenticate.ts";
import { exchangeAuthCode, issueAuthCode } from "../../src/usecases/login.ts";
import { createMemoryAuthDeps } from "../support.ts";

const NOW = new Date("2026-06-01T00:00:00.000Z");
const SUBJECT = "dev@example.com";
const REDIRECT = "http://127.0.0.1:53682/";

async function setup() {
  let now = NOW;
  const deps = createMemoryAuthDeps();
  deps.now = () => now;
  const login = await createLoginRequest();
  const request: AuthorizeRequest = {
    redirectUri: REDIRECT,
    codeChallenge: login.codeChallenge,
    state: login.state,
    client: null,
  };
  const code = await issueAuthCode(deps, { subject: SUBJECT, request });
  return {
    deps,
    code,
    login,
    advance: (ms: number) => {
      now = new Date(now.getTime() + ms);
    },
    exchange: (overrides: Partial<Record<"code" | "codeVerifier" | "redirectUri", unknown>> = {}) =>
      exchangeAuthCode(deps, { code, codeVerifier: login.codeVerifier, redirectUri: REDIRECT, ...overrides }),
  };
}

describe("loopback 로그인 (ADR-06 §3)", () => {
  it("code를 read 토큰으로 바꾸고, 그 토큰으로 인증된다", async () => {
    const { deps, exchange } = await setup();
    const result = await exchange();
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.permission).toBe("read");
    expect(result.subject).toBe(SUBJECT);
    expect(result.expiresAt).toEqual(new Date(NOW.getTime() + TOKEN_TTL_DAYS.read.default * 86_400_000));

    const stored = await deps.tokens.findTokenByPublicId(result.publicId);
    expect(stored).toMatchObject({
      label: SUBJECT,
      subject: SUBJECT,
      issuedVia: "web",
      permission: "read",
      packageScopes: null,
      revokedAt: null,
    });
    expect(JSON.stringify(stored)).not.toContain(result.token.split("_")[2]);

    const auth = await authenticate(deps, `Bearer ${result.token}`);
    expect(auth.ok && auth.principal.scopes).toEqual({ permission: "read" });
  });

  it("code는 한 번만 쓸 수 있다", async () => {
    const { exchange } = await setup();
    expect((await exchange()).ok).toBe(true);
    expect(await exchange()).toEqual({ ok: false, error: "invalid_grant" });
  });

  it("code_verifier가 틀리면 실패하고, code는 그 시도로 소모된다", async () => {
    const { exchange } = await setup();
    const other = await createLoginRequest();
    expect(await exchange({ codeVerifier: other.codeVerifier })).toEqual({ ok: false, error: "invalid_grant" });
    expect(await exchange()).toEqual({ ok: false, error: "invalid_grant" });
  });

  it("redirect_uri가 승인 때와 다르면 실패한다", async () => {
    const { exchange } = await setup();
    expect(await exchange({ redirectUri: "http://127.0.0.1:53683/" })).toEqual({ ok: false, error: "invalid_grant" });
  });

  it("만료 시각에 이르면 실패한다", async () => {
    const { exchange, advance } = await setup();
    advance(AUTH_CODE_TTL_MS);
    expect(await exchange()).toEqual({ ok: false, error: "invalid_grant" });
  });

  it("만료 직전에는 성공한다", async () => {
    const { exchange, advance } = await setup();
    advance(AUTH_CODE_TTL_MS - 1);
    expect((await exchange()).ok).toBe(true);
  });

  it("모르는 code는 실패한다", async () => {
    const { exchange } = await setup();
    expect(await exchange({ code: "A".repeat(43) })).toEqual({ ok: false, error: "invalid_grant" });
  });

  it.each([
    ["code 형식", { code: "short" }],
    ["code 타입", { code: 1 }],
    ["code_verifier 형식", { codeVerifier: "short" }],
    ["redirect_uri 타입", { redirectUri: null }],
  ])("%s가 틀리면 invalid_request이고 code를 소모하지 않는다", async (_name, overrides) => {
    const { exchange } = await setup();
    expect(await exchange(overrides)).toEqual({ ok: false, error: "invalid_request" });
    expect((await exchange()).ok).toBe(true);
  });
});

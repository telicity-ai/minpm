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

describe("loopback login (ADR-06 §3)", () => {
  it("exchanges the code for a read token, and that token authenticates", async () => {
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
      grants: null,
      revokedAt: null,
    });
    expect(JSON.stringify(stored)).not.toContain(result.token.split("_")[2]);

    const auth = await authenticate(deps, `Bearer ${result.token}`);
    expect(auth.ok && auth.principal.scopes).toEqual({ permission: "read" });
  });

  it("a code can be used only once", async () => {
    const { exchange } = await setup();
    expect((await exchange()).ok).toBe(true);
    expect(await exchange()).toEqual({ ok: false, error: "invalid_grant" });
  });

  it("a wrong code_verifier fails, and that attempt consumes the code", async () => {
    const { exchange } = await setup();
    const other = await createLoginRequest();
    expect(await exchange({ codeVerifier: other.codeVerifier })).toEqual({ ok: false, error: "invalid_grant" });
    expect(await exchange()).toEqual({ ok: false, error: "invalid_grant" });
  });

  it("fails when redirect_uri differs from the one used at approval", async () => {
    const { exchange } = await setup();
    expect(await exchange({ redirectUri: "http://127.0.0.1:53683/" })).toEqual({ ok: false, error: "invalid_grant" });
  });

  it("fails once the expiry time is reached", async () => {
    const { exchange, advance } = await setup();
    advance(AUTH_CODE_TTL_MS);
    expect(await exchange()).toEqual({ ok: false, error: "invalid_grant" });
  });

  it("succeeds just before expiry", async () => {
    const { exchange, advance } = await setup();
    advance(AUTH_CODE_TTL_MS - 1);
    expect((await exchange()).ok).toBe(true);
  });

  it("an unknown code fails", async () => {
    const { exchange } = await setup();
    expect(await exchange({ code: "A".repeat(43) })).toEqual({ ok: false, error: "invalid_grant" });
  });

  it.each([
    ["code format", { code: "short" }],
    ["code type", { code: 1 }],
    ["code_verifier format", { codeVerifier: "short" }],
    ["redirect_uri type", { redirectUri: null }],
  ])("a wrong %s is invalid_request and does not consume the code", async (_name, overrides) => {
    const { exchange } = await setup();
    expect(await exchange(overrides)).toEqual({ ok: false, error: "invalid_request" });
    expect((await exchange()).ok).toBe(true);
  });
});

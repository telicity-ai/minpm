import { describe, expect, it } from "vitest";
import {
  createLoginRequest,
  generateAuthCode,
  hashAuthCode,
  isValidCodeVerifier,
  parseAuthorizeRequest,
  pkceChallenge,
} from "../../src/domain/login.ts";

const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const valid: Record<string, string> = {
  redirect_uri: "http://127.0.0.1:53682/",
  code_challenge: CHALLENGE,
  code_challenge_method: "S256",
  state: "abcdefghijklmnopqrstuvwx",
};
const parse = (overrides: Record<string, string | null> = {}) => {
  const params = { ...valid, ...overrides };
  return parseAuthorizeRequest((key) => params[key] ?? null);
};

describe("PKCE (RFC 7636)", () => {
  it("matches the S256 example in RFC 7636 Appendix B", async () => {
    expect(await pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(CHALLENGE);
  });

  it("createLoginRequest builds a matching pair and a different state each time", async () => {
    const a = await createLoginRequest();
    const b = await createLoginRequest();
    expect(await pkceChallenge(a.codeVerifier)).toBe(a.codeChallenge);
    expect(isValidCodeVerifier(a.codeVerifier)).toBe(true);
    expect(a.state).not.toBe(b.state);
    expect(parse({ code_challenge: a.codeChallenge, state: a.state }).ok).toBe(true);
  });

  it.each([
    ["42 chars", "a".repeat(42), false],
    ["43 chars", "a".repeat(43), true],
    ["128 chars", "a".repeat(128), true],
    ["129 chars", "a".repeat(129), false],
    ["character outside the alphabet", `${"a".repeat(42)}+`, false],
  ])("code_verifier %s", (_name, verifier, expected) => {
    expect(isValidCodeVerifier(verifier)).toBe(expected);
  });
});

describe("parseAuthorizeRequest", () => {
  it("accepts a valid request", () => {
    expect(parse({ client: "dev-laptop" })).toEqual({
      ok: true,
      value: { redirectUri: valid.redirect_uri, codeChallenge: CHALLENGE, state: valid.state, client: "dev-laptop" },
    });
  });

  it.each([
    ["localhost", "http://localhost:53682/"],
    ["https", "https://127.0.0.1:53682/"],
    ["no port", "http://127.0.0.1/"],
    ["port 0", "http://127.0.0.1:0/"],
    ["port out of range", "http://127.0.0.1:65536/"],
    ["path", "http://127.0.0.1:53682/callback"],
    ["query", "http://127.0.0.1:53682/?x=1"],
    ["fragment", "http://127.0.0.1:53682/#x"],
    ["userinfo", "http://a@127.0.0.1:53682/"],
    ["ends as a different host", "http://127.0.0.1:53682/.evil.example/"],
    ["external host", "http://evil.example:53682/"],
    ["IPv6", "http://[::1]:53682/"],
    ["missing", null],
  ])("redirect_uri: %s is rejected", (_name, redirect) => {
    expect(parse({ redirect_uri: redirect }).ok).toBe(false);
  });

  it.each([
    ["plain", { code_challenge_method: "plain" }],
    ["method missing", { code_challenge_method: null }],
    ["challenge length", { code_challenge: CHALLENGE.slice(1) }],
    ["challenge character", { code_challenge: `${CHALLENGE.slice(1)}=` }],
    ["state too short", { state: "short" }],
    ["state character", { state: "abcdefghijklmnop<script>" }],
  ])("%s is rejected", (_name, overrides) => {
    expect(parse(overrides).ok).toBe(false);
  });

  it("a client with a bad format is left null instead of rejecting the request", () => {
    const result = parse({ client: "<b>evil</b>" });
    expect(result.ok && result.value.client).toBeNull();
  });
});

describe("one-time code", () => {
  it("builds a plaintext and a hash, and the hash matches the same plaintext", async () => {
    const { code, codeHash } = await generateAuthCode();
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashAuthCode(code)).toBe(codeHash);
    expect((await generateAuthCode()).code).not.toBe(code);
  });
});

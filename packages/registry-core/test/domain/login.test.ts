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
  it("RFC 7636 Appendix B의 S256 예시와 같다", async () => {
    expect(await pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe(CHALLENGE);
  });

  it("createLoginRequest는 맞는 쌍과 매번 다른 state를 만든다", async () => {
    const a = await createLoginRequest();
    const b = await createLoginRequest();
    expect(await pkceChallenge(a.codeVerifier)).toBe(a.codeChallenge);
    expect(isValidCodeVerifier(a.codeVerifier)).toBe(true);
    expect(a.state).not.toBe(b.state);
    expect(parse({ code_challenge: a.codeChallenge, state: a.state }).ok).toBe(true);
  });

  it.each([
    ["42자", "a".repeat(42), false],
    ["43자", "a".repeat(43), true],
    ["128자", "a".repeat(128), true],
    ["129자", "a".repeat(129), false],
    ["허용 밖 문자", `${"a".repeat(42)}+`, false],
  ])("code_verifier %s", (_name, verifier, expected) => {
    expect(isValidCodeVerifier(verifier)).toBe(expected);
  });
});

describe("parseAuthorizeRequest", () => {
  it("올바른 요청을 받는다", () => {
    expect(parse({ client: "dev-laptop" })).toEqual({
      ok: true,
      value: { redirectUri: valid.redirect_uri, codeChallenge: CHALLENGE, state: valid.state, client: "dev-laptop" },
    });
  });

  it.each([
    ["localhost", "http://localhost:53682/"],
    ["https", "https://127.0.0.1:53682/"],
    ["포트 없음", "http://127.0.0.1/"],
    ["포트 0", "http://127.0.0.1:0/"],
    ["포트 범위 밖", "http://127.0.0.1:65536/"],
    ["경로", "http://127.0.0.1:53682/callback"],
    ["쿼리", "http://127.0.0.1:53682/?x=1"],
    ["fragment", "http://127.0.0.1:53682/#x"],
    ["userinfo", "http://a@127.0.0.1:53682/"],
    ["다른 호스트로 끝남", "http://127.0.0.1:53682/.evil.example/"],
    ["외부 호스트", "http://evil.example:53682/"],
    ["IPv6", "http://[::1]:53682/"],
    ["없음", null],
  ])("redirect_uri: %s는 거부한다", (_name, redirect) => {
    expect(parse({ redirect_uri: redirect }).ok).toBe(false);
  });

  it.each([
    ["plain", { code_challenge_method: "plain" }],
    ["method 없음", { code_challenge_method: null }],
    ["challenge 길이", { code_challenge: CHALLENGE.slice(1) }],
    ["challenge 문자", { code_challenge: `${CHALLENGE.slice(1)}=` }],
    ["state 짧음", { state: "short" }],
    ["state 문자", { state: "abcdefghijklmnop<script>" }],
  ])("%s는 거부한다", (_name, overrides) => {
    expect(parse(overrides).ok).toBe(false);
  });

  it("형식이 맞지 않는 client는 요청을 거부하지 않고 null로 둔다", () => {
    const result = parse({ client: "<b>evil</b>" });
    expect(result.ok && result.value.client).toBeNull();
  });
});

describe("일회용 code", () => {
  it("원문과 해시를 만들고, 해시는 같은 원문에서 같다", async () => {
    const { code, codeHash } = await generateAuthCode();
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(codeHash).toMatch(/^[0-9a-f]{64}$/);
    expect(await hashAuthCode(code)).toBe(codeHash);
    expect((await generateAuthCode()).code).not.toBe(code);
  });
});

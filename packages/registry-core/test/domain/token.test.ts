import { describe, expect, it } from "vitest";
import {
  generateToken,
  hashTokenSecret,
  parseBearerToken,
  parseToken,
  resolveTokenExpiry,
  timingSafeEqualHex,
} from "../../src/domain/token.ts";

const ID = "abcdefghij234567";
const SECRET = "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8S9t0UvW";
const TOKEN = `minpm_${ID}_${SECRET}`;

describe("parseToken", () => {
  it("정상 토큰을 id와 secret으로 나눈다", () => {
    expect(SECRET).toHaveLength(43);
    expect(parseToken(TOKEN)).toEqual({ publicId: ID, secret: SECRET });
  });

  it.each([
    ["prefix가 다르다", `other_${ID}_${SECRET}`],
    ["prefix가 대문자다", `MINPM_${ID}_${SECRET}`],
    ["id가 15자다", `minpm_${ID.slice(1)}_${SECRET}`],
    ["id가 17자다", `minpm_${ID}a_${SECRET}`],
    ["id에 대문자가 있다", `minpm_A${ID.slice(1)}_${SECRET}`],
    ["id에 0이 있다", `minpm_0${ID.slice(1)}_${SECRET}`],
    ["id에 1이 있다", `minpm_1${ID.slice(1)}_${SECRET}`],
    ["id에 8이 있다", `minpm_8${ID.slice(1)}_${SECRET}`],
    ["secret이 42자다", `minpm_${ID}_${SECRET.slice(1)}`],
    ["secret이 44자다", `minpm_${ID}_${SECRET}a`],
    ["secret에 -가 있다", `minpm_${ID}_-${SECRET.slice(1)}`],
    ["secret에 _가 있다", `minpm_${ID}__${SECRET.slice(1)}`],
    ["앞에 공백이 있다", ` ${TOKEN}`],
    ["뒤에 공백이 있다", `${TOKEN} `],
    ["뒤에 줄바꿈이 있다", `${TOKEN}\n`],
    ["조각이 모자란다", `minpm_${ID}`],
    ["빈 문자열", ""],
  ])("%s: null", (_name, raw) => {
    expect(parseToken(raw)).toBeNull();
  });
});

describe("parseBearerToken", () => {
  const parsed = { publicId: ID, secret: SECRET };

  it.each([
    ["Bearer", `Bearer ${TOKEN}`],
    ["소문자 bearer", `bearer ${TOKEN}`],
    ["공백 둘", `Bearer  ${TOKEN}`],
  ])("%s: 토큰을 꺼낸다", (_name, header) => {
    expect(parseBearerToken(header)).toEqual(parsed);
  });

  it.each([
    ["null", null],
    ["빈 문자열", ""],
    ["Basic 스킴", `Basic ${TOKEN}`],
    ["스킴만 있다", "Bearer"],
    ["스킴과 공백만 있다", "Bearer "],
    ["토큰 뒤에 다른 것이 붙는다", `Bearer ${TOKEN} extra`],
    ["스킴 없이 토큰만 있다", TOKEN],
    ["토큰이 잘못됐다", "Bearer not-a-token"],
  ])("%s: null", (_name, header) => {
    expect(parseBearerToken(header)).toBeNull();
  });
});

describe("hashTokenSecret", () => {
  it("RFC 4231 test case 2의 HMAC-SHA256 값과 같다", async () => {
    expect(await hashTokenSecret("Jefe", "what do ya want for nothing?")).toBe(
      "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
    );
  });

  it("pepper가 다르면 해시가 다르다", async () => {
    expect(await hashTokenSecret("pepper-a", SECRET)).not.toBe(await hashTokenSecret("pepper-b", SECRET));
  });

  it("소문자 hex 64자다", async () => {
    expect(await hashTokenSecret("pepper", SECRET)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("빈 pepper는 거부한다", async () => {
    await expect(hashTokenSecret("", SECRET)).rejects.toThrow();
  });
});

describe("timingSafeEqualHex", () => {
  it("같으면 true", () => {
    expect(timingSafeEqualHex("abcdef0123", "abcdef0123")).toBe(true);
  });

  it("한 글자가 다르면 false", () => {
    expect(timingSafeEqualHex("abcdef0123", "abcdef0124")).toBe(false);
    expect(timingSafeEqualHex("abcdef0123", "bbcdef0123")).toBe(false);
  });

  it("길이가 다르면 false", () => {
    expect(timingSafeEqualHex("abcdef", "abcdef0")).toBe(false);
  });

  it("빈 문자열끼리는 true", () => {
    expect(timingSafeEqualHex("", "")).toBe(true);
  });
});

describe("generateToken", () => {
  it("형식 정규식을 만족하고 parseToken으로 되돌아온다", async () => {
    const generated = await generateToken("pepper");
    expect(generated.token).toMatch(/^minpm_[a-z2-7]{16}_[0-9A-Za-z]{43}$/);
    const parsed = parseToken(generated.token);
    expect(parsed).not.toBeNull();
    expect(parsed?.publicId).toBe(generated.publicId);
  });

  it("tokenHash는 secret의 HMAC이다", async () => {
    const generated = await generateToken("pepper");
    const parsed = parseToken(generated.token);
    expect(generated.tokenHash).toBe(await hashTokenSecret("pepper", parsed?.secret ?? ""));
  });

  it("여러 번 만들어도 id와 secret이 겹치지 않는다", async () => {
    const tokens = await Promise.all(Array.from({ length: 50 }, () => generateToken("pepper")));
    const parsed = tokens.map((t) => parseToken(t.token));
    expect(new Set(parsed.map((p) => p?.publicId)).size).toBe(50);
    expect(new Set(parsed.map((p) => p?.secret)).size).toBe(50);
  });

  it("알파벳 범위를 벗어나지 않는다", async () => {
    for (let i = 0; i < 20; i++) {
      const parsed = parseToken((await generateToken("pepper")).token);
      expect(parsed?.publicId).toMatch(/^[a-z2-7]{16}$/);
      expect(parsed?.secret).toMatch(/^[0-9A-Za-z]{43}$/);
    }
  });
});

describe("resolveTokenExpiry", () => {
  const now = new Date("2026-01-01T00:00:00.000Z");
  const DAY = 86_400_000;

  it.each([
    ["read", 90],
    ["publish", 30],
    ["admin", 7],
  ] as const)("%s 토큰의 기본 수명은 %i일", (permission, days) => {
    expect(resolveTokenExpiry(permission, undefined, now)).toEqual({
      ok: true,
      expiresAt: new Date(now.getTime() + days * DAY),
    });
  });

  it.each([
    ["read", 180],
    ["publish", 90],
    ["admin", 30],
  ] as const)("%s 토큰은 최대 %i일까지 허용한다", (permission, max) => {
    expect(resolveTokenExpiry(permission, max, now)).toEqual({
      ok: true,
      expiresAt: new Date(now.getTime() + max * DAY),
    });
    expect(resolveTokenExpiry(permission, 1, now)).toEqual({ ok: true, expiresAt: new Date(now.getTime() + DAY) });
  });

  it.each([
    ["read", 181],
    ["publish", 91],
    ["admin", 31],
  ] as const)("%s 토큰은 최대+1(%i일)을 거부한다", (permission, tooMany) => {
    const result = resolveTokenExpiry(permission, tooMany, now);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain(String(tooMany - 1));
    }
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])("%s일은 거부한다", (days) => {
    expect(resolveTokenExpiry("read", days, now).ok).toBe(false);
  });
});

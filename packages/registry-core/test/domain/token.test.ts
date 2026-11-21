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
  it("splits a valid token into id and secret", () => {
    expect(SECRET).toHaveLength(43);
    expect(parseToken(TOKEN)).toEqual({ publicId: ID, secret: SECRET });
  });

  it.each([
    ["prefix differs", `other_${ID}_${SECRET}`],
    ["prefix is uppercase", `MINPM_${ID}_${SECRET}`],
    ["id is 15 characters", `minpm_${ID.slice(1)}_${SECRET}`],
    ["id is 17 characters", `minpm_${ID}a_${SECRET}`],
    ["id has an uppercase letter", `minpm_A${ID.slice(1)}_${SECRET}`],
    ["id has a 0", `minpm_0${ID.slice(1)}_${SECRET}`],
    ["id has a 1", `minpm_1${ID.slice(1)}_${SECRET}`],
    ["id has an 8", `minpm_8${ID.slice(1)}_${SECRET}`],
    ["secret is 42 characters", `minpm_${ID}_${SECRET.slice(1)}`],
    ["secret is 44 characters", `minpm_${ID}_${SECRET}a`],
    ["secret has a -", `minpm_${ID}_-${SECRET.slice(1)}`],
    ["secret has a _", `minpm_${ID}__${SECRET.slice(1)}`],
    ["leading space", ` ${TOKEN}`],
    ["trailing space", `${TOKEN} `],
    ["trailing newline", `${TOKEN}\n`],
    ["missing a piece", `minpm_${ID}`],
    ["empty string", ""],
  ])("%s: null", (_name, raw) => {
    expect(parseToken(raw)).toBeNull();
  });
});

describe("parseBearerToken", () => {
  const parsed = { publicId: ID, secret: SECRET };

  it.each([
    ["Bearer", `Bearer ${TOKEN}`],
    ["lowercase bearer", `bearer ${TOKEN}`],
    ["two spaces", `Bearer  ${TOKEN}`],
  ])("%s: extracts the token", (_name, header) => {
    expect(parseBearerToken(header)).toEqual(parsed);
  });

  it.each([
    ["null", null],
    ["empty string", ""],
    ["Basic scheme", `Basic ${TOKEN}`],
    ["scheme only", "Bearer"],
    ["scheme and spaces only", "Bearer "],
    ["something after the token", `Bearer ${TOKEN} extra`],
    ["token without a scheme", TOKEN],
    ["token is wrong", "Bearer not-a-token"],
  ])("%s: null", (_name, header) => {
    expect(parseBearerToken(header)).toBeNull();
  });
});

describe("hashTokenSecret", () => {
  it("matches the HMAC-SHA256 value of RFC 4231 test case 2", async () => {
    expect(await hashTokenSecret("Jefe", "what do ya want for nothing?")).toBe(
      "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
    );
  });

  it("a different pepper produces a different hash", async () => {
    expect(await hashTokenSecret("pepper-a", SECRET)).not.toBe(await hashTokenSecret("pepper-b", SECRET));
  });

  it("is 64 lowercase hex characters", async () => {
    expect(await hashTokenSecret("pepper", SECRET)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("rejects an empty pepper", async () => {
    await expect(hashTokenSecret("", SECRET)).rejects.toThrow();
  });
});

describe("timingSafeEqualHex", () => {
  it("true when equal", () => {
    expect(timingSafeEqualHex("abcdef0123", "abcdef0123")).toBe(true);
  });

  it("false when one character differs", () => {
    expect(timingSafeEqualHex("abcdef0123", "abcdef0124")).toBe(false);
    expect(timingSafeEqualHex("abcdef0123", "bbcdef0123")).toBe(false);
  });

  it("false when the lengths differ", () => {
    expect(timingSafeEqualHex("abcdef", "abcdef0")).toBe(false);
  });

  it("true for two empty strings", () => {
    expect(timingSafeEqualHex("", "")).toBe(true);
  });
});

describe("generateToken", () => {
  it("matches the format regex and round-trips through parseToken", async () => {
    const generated = await generateToken("pepper");
    expect(generated.token).toMatch(/^minpm_[a-z2-7]{16}_[0-9A-Za-z]{43}$/);
    const parsed = parseToken(generated.token);
    expect(parsed).not.toBeNull();
    expect(parsed?.publicId).toBe(generated.publicId);
  });

  it("tokenHash is the HMAC of the secret", async () => {
    const generated = await generateToken("pepper");
    const parsed = parseToken(generated.token);
    expect(generated.tokenHash).toBe(await hashTokenSecret("pepper", parsed?.secret ?? ""));
  });

  it("ids and secrets do not collide across many generations", async () => {
    const tokens = await Promise.all(Array.from({ length: 50 }, () => generateToken("pepper")));
    const parsed = tokens.map((t) => parseToken(t.token));
    expect(new Set(parsed.map((p) => p?.publicId)).size).toBe(50);
    expect(new Set(parsed.map((p) => p?.secret)).size).toBe(50);
  });

  it("stays inside the alphabet", async () => {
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
  ] as const)("default lifetime of a %s token is %i days", (permission, days) => {
    expect(resolveTokenExpiry(permission, undefined, now)).toEqual({
      ok: true,
      expiresAt: new Date(now.getTime() + days * DAY),
    });
  });

  it.each([
    ["read", 180],
    ["publish", 90],
    ["admin", 30],
  ] as const)("a %s token allows up to %i days", (permission, max) => {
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
  ] as const)("a %s token rejects max+1 (%i days)", (permission, tooMany) => {
    const result = resolveTokenExpiry(permission, tooMany, now);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain(String(tooMany - 1));
    }
  });

  it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])("%s days is rejected", (days) => {
    expect(resolveTokenExpiry("read", days, now).ok).toBe(false);
  });
});

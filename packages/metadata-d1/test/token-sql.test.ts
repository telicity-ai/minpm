import type { TokenRecord } from "@minpm/storage-ports";
import { describe, expect, it } from "vitest";
import { insertTokenSql, listTokensSql, revokeTokenSql, revokeTokensBySubjectSql } from "../src/token-sql.ts";

const record = (overrides: Partial<TokenRecord> = {}): TokenRecord => ({
  publicId: "cabc123",
  tokenHash: "a".repeat(64),
  label: "ci",
  subject: "ops@example.com",
  issuedVia: "cli",
  permission: "publish",
  packageScopes: ["@acme"],
  createdAt: new Date(1_700_000_000_000),
  expiresAt: new Date(1_702_592_000_000),
  revokedAt: null,
  ...overrides,
});

const NOW = new Date(1_700_000_500_000);
const INJECTION = "'); DROP TABLE tokens; --";

describe("insertTokenSql", () => {
  it("한 줄짜리 INSERT 한 문장을 만든다", () => {
    const sql = insertTokenSql(record());
    expect(sql).toBe(
      `INSERT INTO tokens (public_id, token_hash, label, subject, issued_via, scopes_json, expires_at, revoked_at, created_at) VALUES ('cabc123', '${"a".repeat(64)}', 'ci', 'ops@example.com', 'cli', '{"permission":"publish","packageScopes":["@acme"]}', 1702592000000, NULL, 1700000000000)`,
    );
    expect(sql).not.toMatch(/[\r\n]/);
  });

  it("revokedAt이 있으면 epoch ms로 쓴다", () => {
    expect(insertTokenSql(record({ revokedAt: new Date(1_700_000_100_000) }))).toContain(
      ", 1700000100000, 1700000000000)",
    );
  });

  it("label·subject가 null이면 NULL", () => {
    expect(insertTokenSql(record({ label: null, subject: null }))).toContain(
      `'cabc123', '${"a".repeat(64)}', NULL, NULL, 'cli'`,
    );
  });

  it("packageScopes: null은 키를 생략하고, []는 그대로 쓴다", () => {
    expect(insertTokenSql(record({ packageScopes: null }))).toContain(`'{"permission":"publish"}'`);
    expect(insertTokenSql(record({ packageScopes: [] }))).toContain(`'{"permission":"publish","packageScopes":[]}'`);
    expect(insertTokenSql(record({ packageScopes: ["@a", "@b"] }))).toContain(`"packageScopes":["@a","@b"]`);
  });

  it("작은따옴표를 두 배로 이스케이프한다", () => {
    const sql = insertTokenSql(record({ label: "O'Brien", subject: INJECTION }));
    expect(sql).toContain("'O''Brien'");
    expect(sql).toContain("'''); DROP TABLE tokens; --'");
    expect(sql).not.toMatch(/[\r\n]/);
  });

  it("scope 값의 작은따옴표도 이스케이프한다", () => {
    expect(insertTokenSql(record({ packageScopes: ["@o'x"] }))).toContain(`"packageScopes":["@o''x"]`);
  });

  it("유니코드는 그대로 둔다", () => {
    expect(insertTokenSql(record({ label: "배포 토큰 🚀" }))).toContain("'배포 토큰 🚀'");
  });

  it.each(["\n", "\r", "\0", "\t", "\u001f", "\u007f"])("제어 문자 %j가 있는 텍스트를 거부한다", (c) => {
    expect(() => insertTokenSql(record({ label: `a${c}b` }))).toThrow(/label/);
    expect(() => insertTokenSql(record({ subject: `a${c}b` }))).toThrow(/subject/);
    expect(() => insertTokenSql(record({ publicId: `a${c}b` }))).toThrow(/publicId/);
  });

  it("scope 문자열의 제어 문자는 JSON이 이스케이프해 한 줄로 남는다", () => {
    const sql = insertTokenSql(record({ packageScopes: ["@a\nb"] }));
    expect(sql).not.toMatch(/[\r\n]/);
    expect(sql).toContain(String.raw`@a\nb`);
  });

  it("잘못된 tokenHash를 거부하고 값을 메시지에 넣지 않는다", () => {
    const secret = "minpm_cabc123_supersecretvalue";
    for (const tokenHash of [secret, "A".repeat(64), "a".repeat(63), "a".repeat(65), "", `${"a".repeat(63)}'`]) {
      let message = "";
      try {
        insertTokenSql(record({ tokenHash }));
      } catch (e) {
        message = (e as Error).message;
      }
      expect(message).toMatch(/tokenHash/);
      expect(message).not.toContain("supersecretvalue");
    }
  });

  it("잘못된 Date를 거부한다", () => {
    expect(() => insertTokenSql(record({ createdAt: new Date("nope") }))).toThrow(/createdAt/);
    expect(() => insertTokenSql(record({ expiresAt: new Date(Number.NaN) }))).toThrow(/expiresAt/);
    expect(() => insertTokenSql(record({ revokedAt: new Date(Number.NaN) }))).toThrow(/revokedAt/);
    expect(() => insertTokenSql(record({ expiresAt: "1; DROP TABLE tokens" as unknown as Date }))).toThrow(/expiresAt/);
    expect(() => revokeTokenSql("x", new Date(Number.NaN))).toThrow(/now/);
    expect(() => revokeTokensBySubjectSql("x", new Date(Number.NaN))).toThrow(/now/);
  });

  it("허용되지 않은 issuedVia·permission을 거부한다", () => {
    expect(() => insertTokenSql(record({ issuedVia: "x" as never }))).toThrow(/issuedVia/);
    expect(() => insertTokenSql(record({ issuedVia: "cli'; --" as never }))).toThrow(/issuedVia/);
    expect(() => insertTokenSql(record({ permission: "root" as never }))).toThrow(/permission/);
  });

  it("packageScopes가 문자열 배열이 아니면 거부한다", () => {
    expect(() => insertTokenSql(record({ packageScopes: [1] as never }))).toThrow(/packageScopes/);
    expect(() => insertTokenSql(record({ packageScopes: "@acme" as never }))).toThrow(/packageScopes/);
  });
});

describe("listTokensSql", () => {
  it("해시를 고르지 않고 정해진 열을 결정적 순서로 조회한다", () => {
    const sql = listTokensSql();
    expect(sql).toBe(
      "SELECT public_id, label, subject, issued_via, scopes_json, expires_at, revoked_at, created_at FROM tokens ORDER BY created_at DESC, id DESC",
    );
    expect(sql).not.toContain("token_hash");
    expect(sql).not.toContain("*");
  });
});

describe("revokeTokenSql", () => {
  it("미회수 행만 갱신한다", () => {
    expect(revokeTokenSql("cabc123", NOW)).toBe(
      "UPDATE tokens SET revoked_at = 1700000500000 WHERE public_id = 'cabc123' AND revoked_at IS NULL RETURNING public_id",
    );
  });

  it("publicId를 이스케이프하고 제어 문자를 거부한다", () => {
    expect(revokeTokenSql(INJECTION, NOW)).toContain(
      "public_id = '''); DROP TABLE tokens; --' AND revoked_at IS NULL RETURNING public_id",
    );
    expect(() => revokeTokenSql("a\nb", NOW)).toThrow(/publicId/);
  });
});

describe("revokeTokensBySubjectSql", () => {
  it("같은 subject의 미회수 행만 갱신한다", () => {
    expect(revokeTokensBySubjectSql("ops@example.com", NOW)).toBe(
      "UPDATE tokens SET revoked_at = 1700000500000 WHERE subject = 'ops@example.com' AND revoked_at IS NULL RETURNING public_id",
    );
  });

  it("subject를 이스케이프하고 제어 문자를 거부한다", () => {
    expect(revokeTokensBySubjectSql("O'Brien", NOW)).toContain("subject = 'O''Brien'");
    expect(() => revokeTokensBySubjectSql("a\0b", NOW)).toThrow(/subject/);
  });
});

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
  grants: { scopes: ["@acme"], packages: [] },
  createdAt: new Date(1_700_000_000_000),
  expiresAt: new Date(1_702_592_000_000),
  revokedAt: null,
  ...overrides,
});

const NOW = new Date(1_700_000_500_000);
const INJECTION = "'); DROP TABLE tokens; --";

describe("insertTokenSql", () => {
  it("builds the token INSERT and the grant INSERT as one statement per line", () => {
    expect(insertTokenSql(record()).split("\n")).toEqual([
      `INSERT INTO tokens (public_id, token_hash, label, subject, issued_via, permission, package_access, expires_at, revoked_at, created_at) VALUES ('cabc123', '${"a".repeat(64)}', 'ci', 'ops@example.com', 'cli', 'publish', 'listed', 1702592000000, NULL, 1700000000000);`,
      "INSERT OR IGNORE INTO token_grants (token_id, kind, value) SELECT t.id, g.column1, g.column2 FROM tokens AS t, (VALUES ('scope', '@acme')) AS g WHERE t.public_id = 'cabc123';",
    ]);
  });

  it("writes revokedAt as epoch ms when set", () => {
    expect(insertTokenSql(record({ revokedAt: new Date(1_700_000_100_000) }))).toContain(
      ", 1700000100000, 1700000000000)",
    );
  });

  it("writes NULL when label and subject are null", () => {
    expect(insertTokenSql(record({ label: null, subject: null }))).toContain(
      `'cabc123', '${"a".repeat(64)}', NULL, NULL, 'cli'`,
    );
  });

  it("grants null is one 'all' statement; an empty list is one 'listed' statement (allows nothing)", () => {
    const all = insertTokenSql(record({ grants: null }));
    expect(all).toContain("'publish', 'all',");
    expect(all).not.toMatch(/[\r\n]/);
    const none = insertTokenSql(record({ grants: { scopes: [], packages: [] } }));
    expect(none).toContain("'publish', 'listed',");
    expect(none).not.toMatch(/[\r\n]/);
  });

  it("puts scope and package grants in one statement and drops duplicates", () => {
    const sql = insertTokenSql(record({ grants: { scopes: ["@a", "@b", "@a"], packages: ["@c/d", "left-pad"] } }));
    expect(sql).toContain("(VALUES ('scope', '@a'), ('scope', '@b'), ('package', '@c/d'), ('package', 'left-pad'))");
  });

  it("doubles single quotes", () => {
    const sql = insertTokenSql(record({ label: "O'Brien", subject: INJECTION }));
    expect(sql).toContain("'O''Brien'");
    expect(sql).toContain("'''); DROP TABLE tokens; --'");
    expect(sql.split("\n")).toHaveLength(2);
  });

  it("escapes single quotes in grant values too", () => {
    expect(insertTokenSql(record({ grants: { scopes: ["@o'x"], packages: [INJECTION] } }))).toContain(
      "('scope', '@o''x'), ('package', '''); DROP TABLE tokens; --')",
    );
  });

  it("leaves a label as-is", () => {
    expect(insertTokenSql(record({ label: "deploy token" }))).toContain("'deploy token'");
  });

  it.each(["\n", "\r", "\0", "\t", "\u001f", "\u007f"])("rejects text that contains the control character %j", (c) => {
    expect(() => insertTokenSql(record({ label: `a${c}b` }))).toThrow(/label/);
    expect(() => insertTokenSql(record({ subject: `a${c}b` }))).toThrow(/subject/);
    expect(() => insertTokenSql(record({ publicId: `a${c}b` }))).toThrow(/publicId/);
  });

  it("rejects control characters in grant values (they must not split a statement)", () => {
    expect(() => insertTokenSql(record({ grants: { scopes: ["@a\nb"], packages: [] } }))).toThrow(/grants.scopes/);
    expect(() => insertTokenSql(record({ grants: { scopes: [], packages: ["a\rb"] } }))).toThrow(/grants.packages/);
  });

  it("rejects a bad tokenHash and does not put the value in the message", () => {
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

  it("rejects an invalid Date", () => {
    expect(() => insertTokenSql(record({ createdAt: new Date("nope") }))).toThrow(/createdAt/);
    expect(() => insertTokenSql(record({ expiresAt: new Date(Number.NaN) }))).toThrow(/expiresAt/);
    expect(() => insertTokenSql(record({ revokedAt: new Date(Number.NaN) }))).toThrow(/revokedAt/);
    expect(() => insertTokenSql(record({ expiresAt: "1; DROP TABLE tokens" as unknown as Date }))).toThrow(/expiresAt/);
    expect(() => revokeTokenSql("x", new Date(Number.NaN))).toThrow(/now/);
    expect(() => revokeTokensBySubjectSql("x", new Date(Number.NaN))).toThrow(/now/);
  });

  it("rejects an issuedVia or permission that is not allowed", () => {
    expect(() => insertTokenSql(record({ issuedVia: "x" as never }))).toThrow(/issuedVia/);
    expect(() => insertTokenSql(record({ issuedVia: "cli'; --" as never }))).toThrow(/issuedVia/);
    expect(() => insertTokenSql(record({ permission: "root" as never }))).toThrow(/permission/);
  });

  it("rejects grants that are not two string arrays", () => {
    expect(() => insertTokenSql(record({ grants: { scopes: [1], packages: [] } as never }))).toThrow(/grants.scopes/);
    expect(() => insertTokenSql(record({ grants: { scopes: "@acme", packages: [] } as never }))).toThrow(
      /grants.scopes/,
    );
    expect(() => insertTokenSql(record({ grants: { scopes: [] } as never }))).toThrow(/grants.packages/);
    expect(() => insertTokenSql(record({ grants: "@acme" as never }))).toThrow(/grants/);
  });
});

describe("listTokensSql", () => {
  it("selects the fixed columns in a deterministic order and does not select the hash", () => {
    const sql = listTokensSql();
    expect(sql).toBe(
      "SELECT t.public_id, t.label, t.subject, t.issued_via, t.permission, t.package_access, (SELECT json_group_array(json_array(g.kind, g.value)) FROM token_grants AS g WHERE g.token_id = t.id) AS grants_json, t.expires_at, t.revoked_at, t.created_at FROM tokens AS t ORDER BY t.created_at DESC, t.id DESC",
    );
    expect(sql).not.toContain("token_hash");
    expect(sql).not.toContain("*");
  });
});

describe("revokeTokenSql", () => {
  it("updates only unrevoked rows", () => {
    expect(revokeTokenSql("cabc123", NOW)).toBe(
      "UPDATE tokens SET revoked_at = 1700000500000 WHERE public_id = 'cabc123' AND revoked_at IS NULL RETURNING public_id",
    );
  });

  it("escapes publicId and rejects control characters", () => {
    expect(revokeTokenSql(INJECTION, NOW)).toContain(
      "public_id = '''); DROP TABLE tokens; --' AND revoked_at IS NULL RETURNING public_id",
    );
    expect(() => revokeTokenSql("a\nb", NOW)).toThrow(/publicId/);
  });
});

describe("revokeTokensBySubjectSql", () => {
  it("updates only unrevoked rows with that subject", () => {
    expect(revokeTokensBySubjectSql("ops@example.com", NOW)).toBe(
      "UPDATE tokens SET revoked_at = 1700000500000 WHERE subject = 'ops@example.com' AND revoked_at IS NULL RETURNING public_id",
    );
  });

  it("escapes subject and rejects control characters", () => {
    expect(revokeTokensBySubjectSql("O'Brien", NOW)).toContain("subject = 'O''Brien'");
    expect(() => revokeTokensBySubjectSql("a\0b", NOW)).toThrow(/subject/);
  });
});

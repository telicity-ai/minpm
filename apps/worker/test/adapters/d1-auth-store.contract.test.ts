import { env } from "cloudflare:workers";
import { D1AuthStore } from "@minpm/metadata-d1";
import { insertTokenSql, listTokensSql, revokeTokenSql, revokeTokensBySubjectSql } from "@minpm/metadata-d1/token-sql";
import { insertTrustedPublisherSql } from "@minpm/metadata-d1/trust-sql";
import { authStoreContract, sampleAuthCode, sampleTokenRecord } from "@minpm/protocol-tests/contract";
import { describe, expect, it } from "vitest";

authStoreContract("d1", () => ({
  store: new D1AuthStore(env.DB),
  seed: async (record) => {
    await env.DB.exec(insertTokenSql(record));
  },
  seedTrustedPublisher: async (record) => {
    const row = await env.DB.prepare(insertTrustedPublisherSql(record, 10)).first<{ id: number }>();
    if (row === null) throw new Error("trusted publisher was not inserted");
    return row.id;
  },
}));

const INJECTION = "'); DROP TABLE tokens; --";
const uniq = () => crypto.randomUUID();

async function revokedAt(publicId: string): Promise<number | null> {
  const row = await env.DB.prepare("SELECT revoked_at FROM tokens WHERE public_id = ?1")
    .bind(publicId)
    .first<{ revoked_at: number | null }>();
  return row?.revoked_at ?? null;
}

describe("D1AuthStore (D1-specific)", () => {
  const store = () => new D1AuthStore(env.DB);

  it("an injection-attempt string round-trips as-is and the table is still there", async () => {
    for (const text of [INJECTION, "''", "O'Brien", "quarterly release"]) {
      const record = sampleTokenRecord({
        label: text,
        subject: `${text}-${uniq()}`,
        grants: { scopes: [`@${text}`], packages: [`@${text}/x`] },
      });
      await env.DB.exec(insertTokenSql(record));
      expect(await store().findTokenByPublicId(record.publicId)).toEqual(record);
    }
    const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM tokens").first<{ n: number }>();
    expect(count?.n).toBeGreaterThan(0);
  });

  it("empty grants are stored as 'listed' with no grant rows and round-trip as-is", async () => {
    const record = sampleTokenRecord({ grants: { scopes: [], packages: [] } });
    await env.DB.exec(insertTokenSql(record));
    expect((await store().findTokenByPublicId(record.publicId))?.grants).toEqual({ scopes: [], packages: [] });
    const row = await env.DB.prepare("SELECT package_access FROM tokens WHERE public_id = ?1")
      .bind(record.publicId)
      .first<{ package_access: string }>();
    expect(row?.package_access).toBe("listed");
  });

  describe("token_hash is preserved as a 64-character lowercase hex string", () => {
    it.each([
      ["a realistic mix of digits and a-f", "0123456789abcdef".repeat(4)],
      ["64 f characters", "f".repeat(64)],
      ["a string that looks like scientific notation", `1e${"5".repeat(62)}`],
      ["a value whose leading zeros must not disappear", `${"0".repeat(63)}1`],
    ])("%s", async (_name, tokenHash) => {
      const record = sampleTokenRecord({ tokenHash });
      await env.DB.exec(insertTokenSql(record));

      const found = await store().findTokenByPublicId(record.publicId);
      expect(found?.tokenHash).toBe(tokenHash);

      const row = await env.DB.prepare(
        "SELECT typeof(token_hash) AS t, length(token_hash) AS n, token_hash FROM tokens WHERE public_id = ?1",
      )
        .bind(record.publicId)
        .first<{ t: string; n: number; token_hash: string }>();
      expect(row?.t).toBe("text");
      expect(row?.n).toBe(64);
      expect(row?.token_hash).toBe(tokenHash);
    });
  });

  it("revokeTokenSql: fills only unrevoked rows and does not touch revoked or other tokens", async () => {
    const target = sampleTokenRecord();
    const already = sampleTokenRecord({ revokedAt: new Date("2026-01-02T00:00:00.000Z") });
    const other = sampleTokenRecord();
    for (const r of [target, already, other]) await env.DB.exec(insertTokenSql(r));

    const now = new Date("2026-01-05T00:00:00.000Z");
    await env.DB.exec(revokeTokenSql(target.publicId, now));
    await env.DB.exec(revokeTokenSql(already.publicId, now));

    expect(await revokedAt(target.publicId)).toBe(now.getTime());
    expect(await revokedAt(already.publicId)).toBe(already.revokedAt?.getTime());
    expect(await revokedAt(other.publicId)).toBeNull();
  });

  it("running revoke SQL with prepare().all() returns only the revoked public_id rows (already revoked or missing ids are 0 rows)", async () => {
    const target = sampleTokenRecord();
    const already = sampleTokenRecord({ revokedAt: new Date("2026-01-02T00:00:00.000Z") });
    const subject = `ret-${crypto.randomUUID()}`;
    const a = sampleTokenRecord({ subject });
    const b = sampleTokenRecord({ subject });
    for (const r of [target, already, a, b]) await env.DB.exec(insertTokenSql(r));
    const now = new Date("2026-01-05T00:00:00.000Z");

    const hit = await env.DB.prepare(revokeTokenSql(target.publicId, now)).all<{ public_id: string }>();
    expect(hit.results).toEqual([{ public_id: target.publicId }]);
    expect((await env.DB.prepare(revokeTokenSql(target.publicId, now)).all()).results).toEqual([]);
    expect((await env.DB.prepare(revokeTokenSql(already.publicId, now)).all()).results).toEqual([]);
    expect((await env.DB.prepare(revokeTokenSql("nope", now)).all()).results).toEqual([]);

    const bySubject = await env.DB.prepare(revokeTokensBySubjectSql(subject, now)).all<{ public_id: string }>();
    expect(bySubject.results.map((r) => r.public_id).sort()).toEqual([a.publicId, b.publicId].sort());
  });

  it("revoke SQL still runs through env.DB.exec", async () => {
    const t = sampleTokenRecord();
    await env.DB.exec(insertTokenSql(t));
    const now = new Date("2026-01-06T00:00:00.000Z");
    await env.DB.exec(revokeTokenSql(t.publicId, now));
    expect(await revokedAt(t.publicId)).toBe(now.getTime());
  });

  it("revokeTokenSql: an injection-string publicId cannot revoke other rows", async () => {
    const victim = sampleTokenRecord();
    await env.DB.exec(insertTokenSql(victim));
    await env.DB.exec(revokeTokenSql(`x' OR '1'='1`, new Date("2026-01-05T00:00:00.000Z")));
    await env.DB.exec(revokeTokenSql(INJECTION, new Date("2026-01-05T00:00:00.000Z")));
    expect(await revokedAt(victim.publicId)).toBeNull();
  });

  it("revokeTokensBySubjectSql: revokes only unrevoked tokens of the same subject", async () => {
    const subject = `ops-${uniq()}@example.com`;
    const a = sampleTokenRecord({ subject });
    const b = sampleTokenRecord({ subject });
    const done = sampleTokenRecord({ subject, revokedAt: new Date("2026-01-02T00:00:00.000Z") });
    const otherSubject = sampleTokenRecord({ subject: `other-${uniq()}` });
    const noSubject = sampleTokenRecord({ subject: null });
    for (const r of [a, b, done, otherSubject, noSubject]) await env.DB.exec(insertTokenSql(r));

    const now = new Date("2026-01-05T00:00:00.000Z");
    await env.DB.exec(revokeTokensBySubjectSql(subject, now));

    expect(await revokedAt(a.publicId)).toBe(now.getTime());
    expect(await revokedAt(b.publicId)).toBe(now.getTime());
    expect(await revokedAt(done.publicId)).toBe(done.revokedAt?.getTime());
    expect(await revokedAt(otherSubject.publicId)).toBeNull();
    expect(await revokedAt(noSubject.publicId)).toBeNull();
  });

  it("listTokensSql: returns only the contracted columns, without token_hash", async () => {
    await env.DB.exec(insertTokenSql(sampleTokenRecord()));
    const { results } = await env.DB.prepare(listTokensSql()).all<Record<string, unknown>>();
    expect(results.length).toBeGreaterThan(0);
    for (const row of results) {
      expect(Object.keys(row)).toEqual([
        "public_id",
        "label",
        "subject",
        "issued_via",
        "permission",
        "package_access",
        "grants_json",
        "expires_at",
        "revoked_at",
        "created_at",
      ]);
      expect(row).not.toHaveProperty("token_hash");
    }
  });

  it("purgeExpiredOidcTokens also deletes grant rows (ON DELETE CASCADE)", async () => {
    const record = sampleTokenRecord({
      issuedVia: "oidc",
      grants: { scopes: [], packages: [`@acme/cascade-${uniq()}`] },
      expiresAt: new Date("2001-01-01T00:00:00.000Z"),
    });
    await store().insertToken(record);
    const grantsOf = () =>
      env.DB.prepare(
        "SELECT COUNT(*) AS n FROM token_grants WHERE token_id = (SELECT id FROM tokens WHERE public_id = ?1)",
      )
        .bind(record.publicId)
        .first<{ n: number }>();
    expect((await grantsOf())?.n).toBe(1);
    await store().purgeExpiredOidcTokens(new Date("2001-01-02T00:00:00.000Z"));
    expect(await store().findTokenByPublicId(record.publicId)).toBeNull();
    const orphans = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM token_grants WHERE token_id NOT IN (SELECT id FROM tokens)",
    ).first<{ n: number }>();
    expect(orphans?.n).toBe(0);
  });

  it("insertToken writes the token and grants in one transaction: if the token fails, no grant is left", async () => {
    const record = sampleTokenRecord({ grants: { scopes: [], packages: [`@acme/tx-${uniq()}`] } });
    await store().insertToken(record);
    await expect(
      store().insertToken({ ...record, grants: { scopes: ["@evil"], packages: ["@evil/x"] } }),
    ).rejects.toThrow();
    expect((await store().findTokenByPublicId(record.publicId))?.grants).toEqual(record.grants);
  });

  it("useOidcJti deletes jtis that are expired at that moment", async () => {
    const jti = `jti-${uniq()}`;
    const issuer = "https://token.actions.githubusercontent.com";
    const first = {
      issuer,
      jti,
      expiresAt: new Date("2026-01-01T00:05:00.000Z"),
      usedAt: new Date("2026-01-01T00:00:00.000Z"),
    };
    expect(await store().useOidcJti(first)).toBe(true);
    // Using another jti after expiry cleans it up, so the same value can be used again (that JWT is already expired, so it cannot reach exchange).
    expect(
      await store().useOidcJti({ ...first, jti: `jti-${uniq()}`, usedAt: new Date("2026-01-01T00:06:00.000Z") }),
    ).toBe(true);
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM oidc_jtis WHERE jti = ?1")
      .bind(jti)
      .first<{ n: number }>();
    expect(row?.n).toBe(0);
  });

  it("saveAuthCode deletes codes expired at that moment and leaves the rest", async () => {
    const expired = sampleAuthCode({ expiresAt: new Date("2026-01-01T00:00:30.000Z") });
    const live = sampleAuthCode({ expiresAt: new Date("2026-01-01T00:02:00.000Z") });
    await store().saveAuthCode(expired);
    await store().saveAuthCode(live);
    const next = sampleAuthCode({ createdAt: new Date("2026-01-01T00:01:00.000Z") });
    await store().saveAuthCode(next);
    expect(await store().takeAuthCode(expired.codeHash)).toBeNull();
    expect(await store().takeAuthCode(live.codeHash)).toEqual(live);
    expect(await store().takeAuthCode(next.codeHash)).toEqual(next);
  });

  it("auth_codes stores only the code hash, not the plaintext (including the permission CHECK)", async () => {
    const insert = (permission: string) =>
      env.DB.prepare(
        "INSERT INTO auth_codes (code_hash, code_challenge, redirect_uri, subject, permission, expires_at, created_at) VALUES (?1, 'c', 'r', 's', ?2, 1, 0)",
      )
        .bind(crypto.randomUUID(), permission)
        .run();
    await expect(insert("root")).rejects.toThrow();
  });

  describe("a broken row is an error, not null (fail-closed)", () => {
    async function insertRaw(over: Partial<Record<string, unknown>>): Promise<string> {
      const publicId = sampleTokenRecord().publicId;
      const row = {
        public_id: publicId,
        token_hash: "0".repeat(64),
        label: null,
        subject: null,
        issued_via: "cli",
        permission: "publish",
        package_access: "all",
        expires_at: 1_769_000_000_000,
        revoked_at: null,
        created_at: 1_767_000_000_000,
        ...over,
      };
      await env.DB.prepare(
        "INSERT INTO tokens (public_id, token_hash, label, subject, issued_via, permission, package_access, expires_at, revoked_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
      )
        .bind(
          row.public_id,
          row.token_hash,
          row.label,
          row.subject,
          row.issued_via,
          row.permission,
          row.package_access,
          row.expires_at,
          row.revoked_at,
          row.created_at,
        )
        .run();
      return publicId;
    }

    async function errorOf(publicId: string): Promise<Error | null> {
      return store()
        .findTokenByPublicId(publicId)
        .then(
          () => null,
          (e: unknown) => e as Error,
        );
    }

    it.each([
      ["expires_at is not an integer", { expires_at: 1.5 }],
      ["created_at is a string", { created_at: "yesterday" }],
      ["revoked_at is not an integer", { revoked_at: 2.5 }],
      ["expires_at is outside the Date range", { expires_at: 8.7e15 }],
      ["created_at is outside the Date range", { created_at: 8.7e15 }],
      ["revoked_at is outside the Date range", { revoked_at: 8.7e15 }],
    ] as const)("%s", async (_name, over) => {
      const publicId = await insertRaw(over);
      const error = await errorOf(publicId);
      expect(error).toBeInstanceOf(Error);
      expect(error?.message).toContain(publicId);
      expect(error?.message).not.toContain("0".repeat(64));
    });

    it.each([
      ["issued_via", { issued_via: "bogus" }],
      ["permission", { permission: "root" }],
      ["package_access", { package_access: "some" }],
      ["package_access NULL", { package_access: null }],
    ])("%s outside the union is blocked by a CHECK or NOT NULL constraint", async (_name, over) => {
      // The schema blocks it, so there is no path that reaches the adapter. Confirms the constraint both the Worker and CLI write paths rely on is still in force.
      await expect(insertRaw(over)).rejects.toThrow();
    });

    it("a grant kind outside the union is blocked by a CHECK constraint", async () => {
      const publicId = await insertRaw({ package_access: "listed" });
      await expect(
        env.DB.prepare(
          "INSERT INTO token_grants (token_id, kind, value) SELECT id, 'everything', '*' FROM tokens WHERE public_id = ?1",
        )
          .bind(publicId)
          .run(),
      ).rejects.toThrow(/CHECK/);
      expect((await store().findTokenByPublicId(publicId))?.grants).toEqual({ scopes: [], packages: [] });
    });

    it("a grant pointing at a missing token cannot be inserted (FOREIGN KEY)", async () => {
      await expect(
        env.DB.prepare("INSERT INTO token_grants (token_id, kind, value) VALUES (987654321, 'scope', '@acme')").run(),
      ).rejects.toThrow(/FOREIGN KEY/);
    });
  });
});

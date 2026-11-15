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

describe("D1AuthStore (D1 고유)", () => {
  const store = () => new D1AuthStore(env.DB);

  it("주입 시도 문자열이 그대로 왕복하고 테이블이 살아 있다", async () => {
    for (const text of [INJECTION, "''", "O'Brien", "한글 🚀 ü"]) {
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

  it("빈 grants는 'listed'와 grant 없음으로 저장되고 그대로 왕복한다", async () => {
    const record = sampleTokenRecord({ grants: { scopes: [], packages: [] } });
    await env.DB.exec(insertTokenSql(record));
    expect((await store().findTokenByPublicId(record.publicId))?.grants).toEqual({ scopes: [], packages: [] });
    const row = await env.DB.prepare("SELECT package_access FROM tokens WHERE public_id = ?1")
      .bind(record.publicId)
      .first<{ package_access: string }>();
    expect(row?.package_access).toBe("listed");
  });

  describe("token_hash는 소문자 hex 64자 문자열 그대로 보존된다", () => {
    it.each([
      ["숫자와 a-f가 섞인 실제 모양", "0123456789abcdef".repeat(4)],
      ["f만 64자", "f".repeat(64)],
      ["지수 표기 숫자처럼 보이는 문자열", `1e${"5".repeat(62)}`],
      ["앞자리 0이 사라지면 안 되는 값", `${"0".repeat(63)}1`],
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

  it("revokeTokenSql: 미회수만 채우고, 회수된 것·다른 토큰은 건드리지 않는다", async () => {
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

  it("revoke SQL을 prepare().all()로 실행하면 회수된 public_id 행만 돌아온다(이미 회수·없는 id는 0행)", async () => {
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

  it("revoke SQL은 env.DB.exec로도 여전히 실행된다", async () => {
    const t = sampleTokenRecord();
    await env.DB.exec(insertTokenSql(t));
    const now = new Date("2026-01-06T00:00:00.000Z");
    await env.DB.exec(revokeTokenSql(t.publicId, now));
    expect(await revokedAt(t.publicId)).toBe(now.getTime());
  });

  it("revokeTokenSql: 주입 문자열 publicId는 다른 행을 회수하지 못한다", async () => {
    const victim = sampleTokenRecord();
    await env.DB.exec(insertTokenSql(victim));
    await env.DB.exec(revokeTokenSql(`x' OR '1'='1`, new Date("2026-01-05T00:00:00.000Z")));
    await env.DB.exec(revokeTokenSql(INJECTION, new Date("2026-01-05T00:00:00.000Z")));
    expect(await revokedAt(victim.publicId)).toBeNull();
  });

  it("revokeTokensBySubjectSql: 같은 subject의 미회수만 회수한다", async () => {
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

  it("listTokensSql: token_hash 없이 계약된 열만 돌려준다", async () => {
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

  it("purgeExpiredOidcTokens는 grant 행도 함께 지운다 (ON DELETE CASCADE)", async () => {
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

  it("insertToken은 토큰과 grant를 한 트랜잭션으로 쓴다: 토큰이 실패하면 grant도 남지 않는다", async () => {
    const record = sampleTokenRecord({ grants: { scopes: [], packages: [`@acme/tx-${uniq()}`] } });
    await store().insertToken(record);
    await expect(
      store().insertToken({ ...record, grants: { scopes: ["@evil"], packages: ["@evil/x"] } }),
    ).rejects.toThrow();
    expect((await store().findTokenByPublicId(record.publicId))?.grants).toEqual(record.grants);
  });

  it("useOidcJti는 그 시점에 만료된 jti를 지운다", async () => {
    const jti = `jti-${uniq()}`;
    const issuer = "https://token.actions.githubusercontent.com";
    const first = {
      issuer,
      jti,
      expiresAt: new Date("2026-01-01T00:05:00.000Z"),
      usedAt: new Date("2026-01-01T00:00:00.000Z"),
    };
    expect(await store().useOidcJti(first)).toBe(true);
    // 만료 뒤에 다른 jti를 쓰면 정리되고, 같은 값을 다시 쓸 수 있게 된다(그 JWT는 이미 만료라 교환까지 가지 못한다).
    expect(
      await store().useOidcJti({ ...first, jti: `jti-${uniq()}`, usedAt: new Date("2026-01-01T00:06:00.000Z") }),
    ).toBe(true);
    const row = await env.DB.prepare("SELECT COUNT(*) AS n FROM oidc_jtis WHERE jti = ?1")
      .bind(jti)
      .first<{ n: number }>();
    expect(row?.n).toBe(0);
  });

  it("saveAuthCode는 그 시점에 만료된 code를 지우고 나머지는 남긴다", async () => {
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

  it("auth_codes에는 code 원문이 아니라 해시만 있다 (permission CHECK 포함)", async () => {
    const insert = (permission: string) =>
      env.DB.prepare(
        "INSERT INTO auth_codes (code_hash, code_challenge, redirect_uri, subject, permission, expires_at, created_at) VALUES (?1, 'c', 'r', 's', ?2, 1, 0)",
      )
        .bind(crypto.randomUUID(), permission)
        .run();
    await expect(insert("root")).rejects.toThrow();
  });

  describe("깨진 행은 null이 아니라 오류 (fail-closed)", () => {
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
      ["expires_at이 정수가 아님", { expires_at: 1.5 }],
      ["created_at이 문자열", { created_at: "yesterday" }],
      ["revoked_at이 정수가 아님", { revoked_at: 2.5 }],
      ["expires_at이 Date 범위 밖", { expires_at: 8.7e15 }],
      ["created_at이 Date 범위 밖", { created_at: 8.7e15 }],
      ["revoked_at이 Date 범위 밖", { revoked_at: 8.7e15 }],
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
    ])("%s가 유니온 밖이면 CHECK·NOT NULL 제약이 삽입을 막는다", async (_name, over) => {
      // 스키마가 막으므로 어댑터까지 오는 경로는 없다. Worker와 CLI 두 쓰기 경로가 함께 기대는 제약이 살아 있음을 확인한다.
      await expect(insertRaw(over)).rejects.toThrow();
    });

    it("grant의 kind가 유니온 밖이면 CHECK 제약이 막는다", async () => {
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

    it("없는 토큰을 가리키는 grant는 넣을 수 없다 (FOREIGN KEY)", async () => {
      await expect(
        env.DB.prepare("INSERT INTO token_grants (token_id, kind, value) VALUES (987654321, 'scope', '@acme')").run(),
      ).rejects.toThrow(/FOREIGN KEY/);
    });
  });
});

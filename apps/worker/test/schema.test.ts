import { env } from "cloudflare:workers";
import { SCHEMA_VERSION } from "@minpm/metadata-d1";
import { beforeEach, describe, expect, it } from "vitest";

const NOW = 1_700_000_000_000;

describe("D1 schema (§3.2)", () => {
  // 테스트 간 D1 상태가 공유되므로 매번 데이터를 비우고 시작한다.
  beforeEach(async () => {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM dist_tags"),
      env.DB.prepare("DELETE FROM versions"),
      env.DB.prepare("DELETE FROM packages"),
      env.DB.prepare(
        "INSERT INTO packages (id, name, visibility, created_at, updated_at) VALUES (1, '@acme/ui', 'private', ?1, ?1)",
      ).bind(NOW),
    ]);
  });

  it("migration이 모든 테이블을 만든다", async () => {
    // _cf_*, sqlite_* 내부 테이블과 wrangler의 d1_migrations는 제외한다.
    const { results } = await env.DB.prepare(
      `SELECT name FROM sqlite_master
       WHERE type = 'table'
         AND name NOT LIKE '\\_%' ESCAPE '\\'
         AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'
         AND name <> 'd1_migrations'
       ORDER BY name`,
    ).all<{ name: string }>();
    expect(results.map((r) => r.name)).toEqual([
      "auth_codes",
      "dist_tags",
      "oidc_jtis",
      "packages",
      "settings",
      "token_grants",
      "tokens",
      "trusted_publishers",
      "versions",
    ]);
  });

  it("settings.schema_version이 코드의 SCHEMA_VERSION과 일치한다", async () => {
    const row = await env.DB.prepare("SELECT value_json FROM settings WHERE key = 'schema_version'").first<{
      value_json: string;
    }>();
    expect(JSON.parse(row?.value_json ?? "null")).toBe(SCHEMA_VERSION);
  });

  it("INV-1: 같은 (package, version)은 두 번 예약할 수 없다", async () => {
    const reserve = env.DB.prepare(
      "INSERT INTO versions (package_id, version, status, reservation_id) VALUES (1, '1.0.0', 'STAGING', ?1)",
    );
    await reserve.bind("r1").run();
    await expect(reserve.bind("r2").run()).rejects.toThrow(/UNIQUE/);
  });

  it("tokens는 public_id로 조회하고, 같은 public_id를 두 번 발급할 수 없다 (ADR-06)", async () => {
    const insert = env.DB.prepare(
      `INSERT INTO tokens (public_id, token_hash, label, subject, issued_via, permission, package_access, expires_at, created_at)
       VALUES (?1, 'h', 'ci', 'ops@example.com', 'cli', 'read', 'all', ?2, ?3)`,
    );
    await env.DB.prepare("DELETE FROM tokens").run();
    await insert.bind("abcdefghijklmnop", NOW + 1000, NOW).run();
    await expect(insert.bind("abcdefghijklmnop", NOW + 1000, NOW).run()).rejects.toThrow(/UNIQUE/);
  });

  it("tokens: 만료 없는 토큰과 알 수 없는 발급 경로는 만들 수 없다 (ADR-06 §4)", async () => {
    const insert = (expires: number | null, via: string) =>
      env.DB.prepare(
        `INSERT INTO tokens (public_id, token_hash, issued_via, permission, package_access, expires_at, created_at)
         VALUES (?1, 'h', ?2, 'read', 'all', ?3, ?4)`,
      )
        .bind(crypto.randomUUID(), via, expires, NOW)
        .run();
    await expect(insert(null, "cli")).rejects.toThrow(/NOT NULL/);
    await expect(insert(NOW + 1, "email")).rejects.toThrow(/CHECK/);
  });

  it("INV-2: blob 정보가 없는 버전은 AVAILABLE이 될 수 없다", async () => {
    await expect(
      env.DB.prepare("INSERT INTO versions (package_id, version, status) VALUES (1, '1.0.0', 'AVAILABLE')").run(),
    ).rejects.toThrow(/CHECK/);
  });

  it("tokens에 scopes_json이 없다: 이전 코드는 권한을 넓히지 않고 실패한다 (ADR-07 §5)", async () => {
    await expect(env.DB.prepare("SELECT scopes_json FROM tokens").all()).rejects.toThrow(/scopes_json/);
  });

  it("trusted_publishers: 같은 정책은 두 번 넣을 수 없다 (environment NULL 포함)", async () => {
    await env.DB.prepare("DELETE FROM trusted_publishers").run();
    const insert = (environment: string | null) =>
      env.DB.prepare(
        `INSERT INTO trusted_publishers (package_name, provider, owner, repository, workflow, environment, created_at)
         VALUES ('@acme/ui', 'github', 'acme', 'ui', 'release.yml', ?1, ?2)`,
      )
        .bind(environment, NOW)
        .run();
    await insert(null);
    await expect(insert(null)).rejects.toThrow(/UNIQUE/);
    await insert("release");
    await expect(insert("release")).rejects.toThrow(/UNIQUE/);
    await expect(insert("")).rejects.toThrow(/CHECK/);
  });

  it("trusted_publishers: 모르는 provider는 넣을 수 없다", async () => {
    await expect(
      env.DB.prepare(
        `INSERT INTO trusted_publishers (package_name, provider, owner, repository, workflow, created_at)
         VALUES ('@acme/x', 'jenkins', 'acme', 'x', 'release.yml', ?1)`,
      )
        .bind(NOW)
        .run(),
    ).rejects.toThrow(/CHECK/);
  });
});

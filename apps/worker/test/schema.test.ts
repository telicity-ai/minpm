import { env } from "cloudflare:workers";
import { SCHEMA_VERSION } from "@minpm/metadata-d1";
import { beforeEach, describe, expect, it } from "vitest";

const NOW = 1_700_000_000_000;

describe("D1 schema (§3.2)", () => {
  // D1 state is shared across tests, so each test starts by clearing data.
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

  it("migrations create every table", async () => {
    // Excludes _cf_* and sqlite_* internal tables and wrangler's d1_migrations.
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

  it("settings.schema_version matches SCHEMA_VERSION in code", async () => {
    const row = await env.DB.prepare("SELECT value_json FROM settings WHERE key = 'schema_version'").first<{
      value_json: string;
    }>();
    expect(JSON.parse(row?.value_json ?? "null")).toBe(SCHEMA_VERSION);
  });

  it("INV-1: the same (package, version) cannot be reserved twice", async () => {
    const reserve = env.DB.prepare(
      "INSERT INTO versions (package_id, version, status, reservation_id) VALUES (1, '1.0.0', 'STAGING', ?1)",
    );
    await reserve.bind("r1").run();
    await expect(reserve.bind("r2").run()).rejects.toThrow(/UNIQUE/);
  });

  it("tokens are looked up by public_id, and the same public_id cannot be issued twice (ADR-06)", async () => {
    const insert = env.DB.prepare(
      `INSERT INTO tokens (public_id, token_hash, label, subject, issued_via, permission, package_access, expires_at, created_at)
       VALUES (?1, 'h', 'ci', 'ops@example.com', 'cli', 'read', 'all', ?2, ?3)`,
    );
    await env.DB.prepare("DELETE FROM tokens").run();
    await insert.bind("abcdefghijklmnop", NOW + 1000, NOW).run();
    await expect(insert.bind("abcdefghijklmnop", NOW + 1000, NOW).run()).rejects.toThrow(/UNIQUE/);
  });

  it("tokens: a token with no expiry or an unknown issuance path cannot be created (ADR-06 §4)", async () => {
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

  it("INV-2: a version with no blob info cannot become AVAILABLE", async () => {
    await expect(
      env.DB.prepare("INSERT INTO versions (package_id, version, status) VALUES (1, '1.0.0', 'AVAILABLE')").run(),
    ).rejects.toThrow(/CHECK/);
  });

  it("tokens has no scopes_json: old code fails without widening permissions (ADR-07 §5)", async () => {
    await expect(env.DB.prepare("SELECT scopes_json FROM tokens").all()).rejects.toThrow(/scopes_json/);
  });

  it("trusted_publishers: the same policy cannot be inserted twice (including a NULL environment)", async () => {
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

  it("trusted_publishers: an unknown provider cannot be inserted", async () => {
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

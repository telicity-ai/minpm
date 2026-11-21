import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { D1AuthStore } from "@minpm/metadata-d1";
import { describe, expect, it } from "vitest";

/**
 * Migration 0004 (ADR-07 §5): moves `tokens.scopes_json` into the `permission` and `package_access` columns and `token_grants`.
 * Applies through 0003 on an empty D1, inserts rows in the old shape, then applies 0004 and checks that the conversion does not widen permissions.
 */

const before0004 = env.TEST_MIGRATIONS.filter((m) => m.name < "0004");
const from0004 = env.TEST_MIGRATIONS.filter((m) => m.name >= "0004");

const EXPIRES = 1_900_000_000_000;
const CREATED = 1_700_000_000_000;

interface LegacyRow {
  id: string;
  scopesJson: string;
  revokedAt?: number;
}

/** Rows to insert into `tokens` as of 0002. Mixes valid rows with broken rows the old code could not use either. */
const LEGACY: LegacyRow[] = [
  { id: "scopedpublish001", scopesJson: '{"permission":"publish","packageScopes":["@beta","@acme","@acme"]}' },
  { id: "unrestricted0001", scopesJson: '{"permission":"read"}' },
  { id: "emptyscopes00001", scopesJson: '{"permission":"admin","packageScopes":[]}' },
  { id: "revokedalready01", scopesJson: '{"permission":"publish"}', revokedAt: 5 },
  { id: "corruptnotjson01", scopesJson: "not json" },
  { id: "corruptarray0001", scopesJson: "[]" },
  { id: "corruptnull00001", scopesJson: "null" },
  { id: "corruptperm00001", scopesJson: '{"permission":"root"}' },
  { id: "corruptnoperm001", scopesJson: '{"packageScopes":["@acme"]}' },
  { id: "corruptscopetyp1", scopesJson: '{"permission":"read","packageScopes":[1]}' },
  { id: "corruptscopestr1", scopesJson: '{"permission":"read","packageScopes":"@acme"}' },
  { id: "corruptscopenul1", scopesJson: '{"permission":"read","packageScopes":null}' },
  { id: "corruptrevoked01", scopesJson: '{"permission":"root"}', revokedAt: 7 },
];

describe("migration 0004", () => {
  it("converts existing tokens and moves broken rows to revoked tokens that allow nothing", async () => {
    const db = env.MIGRATION_TEST_DB;
    expect(before0004.map((m) => m.name)).toHaveLength(3);
    await applyD1Migrations(db, before0004);

    await db.batch(
      LEGACY.map((row) =>
        db
          .prepare(
            "INSERT INTO tokens (public_id, token_hash, label, subject, issued_via, scopes_json, expires_at, revoked_at, created_at) VALUES (?1, ?2, 'l', 's', 'cli', ?3, ?4, ?5, ?6)",
          )
          .bind(row.id, "0".repeat(64), row.scopesJson, EXPIRES, row.revokedAt ?? null, CREATED),
      ),
    );

    const migratedAt = Date.now();
    await applyD1Migrations(db, from0004);

    const store = new D1AuthStore(db);
    const read = async (id: string) => {
      const record = await store.findTokenByPublicId(id);
      if (record === null) throw new Error(`${id} is missing`);
      return record;
    };

    expect(await read("scopedpublish001")).toMatchObject({
      permission: "publish",
      grants: { scopes: ["@acme", "@beta"], packages: [] },
      revokedAt: null,
      expiresAt: new Date(EXPIRES),
      createdAt: new Date(CREATED),
    });
    expect(await read("unrestricted0001")).toMatchObject({ permission: "read", grants: null, revokedAt: null });
    expect(await read("emptyscopes00001")).toMatchObject({
      permission: "admin",
      grants: { scopes: [], packages: [] },
      revokedAt: null,
    });
    expect(await read("revokedalready01")).toMatchObject({
      permission: "publish",
      grants: null,
      revokedAt: new Date(5),
    });

    for (const row of LEGACY.filter((r) => r.id.startsWith("corrupt"))) {
      const record = await read(row.id);
      expect(record, row.id).toMatchObject({ permission: "read", grants: { scopes: [], packages: [] } });
      if (row.revokedAt !== undefined) {
        expect(record.revokedAt, row.id).toEqual(new Date(row.revokedAt));
      } else {
        // Revoked at the migration time (second resolution).
        expect(record.revokedAt?.getTime(), row.id).toBeGreaterThanOrEqual(Math.floor(migratedAt / 1000) * 1000 - 1000);
      }
    }

    const grants = await db.prepare("SELECT COUNT(*) AS n FROM token_grants").first<{ n: number }>();
    expect(grants?.n).toBe(2);
    const version = await db
      .prepare("SELECT value_json FROM settings WHERE key = 'schema_version'")
      .first<{ value_json: string }>();
    expect(version?.value_json).toBe("4");
    const leftovers = await db
      .prepare("SELECT name FROM sqlite_master WHERE name IN ('tokens_0004', 'token_scopes_0004')")
      .all();
    expect(leftovers.results).toEqual([]);
  });
});

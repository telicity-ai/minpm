import type { AuthCodeRecord, AuthStore, TokenRecord, TrustedPublisherRecord } from "@minpm/storage-ports";
import { describe, expect, it } from "vitest";

export interface AuthStoreFixture {
  store: AuthStore;
  /** Stands in for the issuance path. An adapter provides how this record is written to its store (token-sql for D1). */
  seed(record: TokenRecord): Promise<void>;
  /** Stands in for the operator CLI's `minpm trust add` (trust-sql for D1). Returns the assigned id. */
  seedTrustedPublisher(record: Omit<TrustedPublisherRecord, "id">): Promise<number>;
}

const sampleRecord = (overrides: Partial<TokenRecord> = {}): TokenRecord => ({
  publicId: `c${crypto.randomUUID().replaceAll("-", "").slice(0, 15)}`,
  tokenHash: "0".repeat(64),
  label: "ci",
  subject: "ops@example.com",
  issuedVia: "cli",
  permission: "publish",
  grants: { scopes: ["@acme"], packages: [] },
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  expiresAt: new Date("2026-01-31T00:00:00.000Z"),
  revokedAt: null,
  ...overrides,
});

const sampleAuthCode = (overrides: Partial<AuthCodeRecord> = {}): AuthCodeRecord => ({
  codeHash: crypto.randomUUID().replaceAll("-", "").padEnd(64, "0"),
  codeChallenge: "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM",
  redirectUri: "http://127.0.0.1:53682/",
  subject: "dev@example.com",
  permission: "read",
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  expiresAt: new Date("2026-01-01T00:01:00.000Z"),
  ...overrides,
});

const uniq = () => crypto.randomUUID().replaceAll("-", "").slice(0, 12);

const samplePublisher = (
  overrides: Partial<Omit<TrustedPublisherRecord, "id">> = {},
): Omit<TrustedPublisherRecord, "id"> => ({
  packageName: `@acme/pkg-${uniq()}`,
  provider: "github",
  owner: "acme",
  repository: "ui",
  workflow: "release.yml",
  environment: null,
  createdAt: new Date("2026-01-01T00:00:00.000Z"),
  ...overrides,
});

/** AuthStore contract (`storage-ports/src/auth-store.ts`). */
export function authStoreContract(
  label: string,
  createFixture: () => AuthStoreFixture | Promise<AuthStoreFixture>,
): void {
  describe(`AuthStore contract: ${label}`, () => {
    it("returns the record unchanged for a publicId", async () => {
      const { store, seed } = await createFixture();
      const record = sampleRecord();
      await seed(record);
      expect(await store.findTokenByPublicId(record.publicId)).toEqual(record);
    });

    it("a token with no package limit has grants null", async () => {
      const { store, seed } = await createFixture();
      const record = sampleRecord({ grants: null, label: null, subject: null });
      await seed(record);
      expect(await store.findTokenByPublicId(record.publicId)).toEqual(record);
    });

    it("returns a revoked token together with revokedAt (the caller decides)", async () => {
      const { store, seed } = await createFixture();
      const record = sampleRecord({ revokedAt: new Date("2026-01-02T00:00:00.000Z") });
      await seed(record);
      expect((await store.findTokenByPublicId(record.publicId))?.revokedAt).toEqual(record.revokedAt);
    });

    it("an unknown publicId is null", async () => {
      const { store } = await createFixture();
      expect(await store.findTokenByPublicId("does-not-exist")).toBeNull();
    });

    it("returns a token inserted with insertToken unchanged", async () => {
      const { store } = await createFixture();
      for (const record of [
        sampleRecord({ issuedVia: "web", permission: "read", grants: null }),
        sampleRecord({ label: null, subject: null }),
        sampleRecord({ grants: { scopes: [], packages: [] } }),
        sampleRecord({ issuedVia: "oidc", grants: { scopes: [], packages: ["@acme/ui"] } }),
        sampleRecord({ grants: { scopes: ["@acme", "@beta"], packages: ["@gamma/x", "lodash"] } }),
      ]) {
        await store.insertToken(record);
        expect(await store.findTokenByPublicId(record.publicId)).toEqual(record);
      }
    });

    it("each grants list comes back sorted and without duplicates", async () => {
      const { store } = await createFixture();
      const record = sampleRecord({ grants: { scopes: ["@b", "@a", "@b"], packages: ["z", "@x/y", "z"] } });
      await store.insertToken(record);
      expect((await store.findTokenByPublicId(record.publicId))?.grants).toEqual({
        scopes: ["@a", "@b"],
        packages: ["@x/y", "z"],
      });
    });

    it("empty grants are not rewritten to unrestricted (null) (fail-closed)", async () => {
      const { store, seed } = await createFixture();
      const inserted = sampleRecord({ grants: { scopes: [], packages: [] } });
      await store.insertToken(inserted);
      expect((await store.findTokenByPublicId(inserted.publicId))?.grants).toEqual({ scopes: [], packages: [] });
      const seeded = sampleRecord({ grants: { scopes: [], packages: [] } });
      await seed(seeded);
      expect((await store.findTokenByPublicId(seeded.publicId))?.grants).toEqual({ scopes: [], packages: [] });
    });

    it("insertToken: the same publicId throws instead of overwriting", async () => {
      const { store } = await createFixture();
      const record = sampleRecord();
      await store.insertToken(record);
      await expect(store.insertToken({ ...record, label: "other" })).rejects.toThrow();
      expect(await store.findTokenByPublicId(record.publicId)).toEqual(record);
    });

    it("an auth code is taken unchanged, and the second take is null", async () => {
      const { store } = await createFixture();
      const code = sampleAuthCode();
      await store.saveAuthCode(code);
      expect(await store.takeAuthCode(code.codeHash)).toEqual(code);
      expect(await store.takeAuthCode(code.codeHash)).toBeNull();
    });

    it("concurrent takes of the same auth code yield only one", async () => {
      const { store } = await createFixture();
      const code = sampleAuthCode();
      await store.saveAuthCode(code);
      const results = await Promise.all(Array.from({ length: 5 }, () => store.takeAuthCode(code.codeHash)));
      expect(results.filter((r) => r !== null)).toEqual([code]);
    });

    it("an unknown auth code is null and does not take a different code", async () => {
      const { store } = await createFixture();
      const code = sampleAuthCode();
      await store.saveAuthCode(code);
      expect(await store.takeAuthCode("f".repeat(64))).toBeNull();
      expect(await store.takeAuthCode(code.codeHash)).toEqual(code);
    });

    it("saveAuthCode: the same codeHash throws", async () => {
      const { store } = await createFixture();
      const code = sampleAuthCode();
      await store.saveAuthCode(code);
      await expect(store.saveAuthCode({ ...code, subject: "other@example.com" })).rejects.toThrow();
    });

    it("returns every trust policy for a package name and does not mix in another package's policies", async () => {
      const { store, seedTrustedPublisher } = await createFixture();
      const packageName = `@acme/pkg-${uniq()}`;
      const a = samplePublisher({ packageName });
      const b = samplePublisher({ packageName, workflow: "publish.yaml", environment: "release" });
      const idA = await seedTrustedPublisher(a);
      const idB = await seedTrustedPublisher(b);
      await seedTrustedPublisher(samplePublisher());

      const found = await store.findTrustedPublishers(packageName);
      expect(found.sort((x, y) => x.id - y.id)).toEqual([
        { ...a, id: idA },
        { ...b, id: idB },
      ]);
    });

    it("a package with no trust policy is an empty array", async () => {
      const { store } = await createFixture();
      expect(await store.findTrustedPublishers(`@acme/none-${uniq()}`)).toEqual([]);
    });

    it("trust-policy name comparison is case-sensitive", async () => {
      const { store, seedTrustedPublisher } = await createFixture();
      const packageName = `@acme/case-${uniq()}`;
      await seedTrustedPublisher(samplePublisher({ packageName }));
      expect(await store.findTrustedPublishers(packageName.toUpperCase())).toEqual([]);
    });

    it("the same (issuer, jti) can be used only once", async () => {
      const { store } = await createFixture();
      const record = {
        issuer: "https://token.actions.githubusercontent.com",
        jti: `jti-${uniq()}`,
        expiresAt: new Date("2026-01-01T00:10:00.000Z"),
        usedAt: new Date("2026-01-01T00:00:00.000Z"),
      };
      expect(await store.useOidcJti(record)).toBe(true);
      expect(await store.useOidcJti(record)).toBe(false);
      // A different issuer is a different JWT.
      expect(await store.useOidcJti({ ...record, issuer: "https://gitlab.com" })).toBe(true);
    });

    it("concurrent use of the same jti yields only one true", async () => {
      const { store } = await createFixture();
      const record = {
        issuer: "https://token.actions.githubusercontent.com",
        jti: `jti-${uniq()}`,
        expiresAt: new Date("2026-01-01T00:10:00.000Z"),
        usedAt: new Date("2026-01-01T00:00:00.000Z"),
      };
      const results = await Promise.all(Array.from({ length: 5 }, () => store.useOidcJti(record)));
      expect(results.filter(Boolean)).toHaveLength(1);
    });

    it("purgeExpiredOidcTokens deletes only oidc tokens expired by the cutoff", async () => {
      const { store } = await createFixture();
      const cutoff = new Date("2030-01-01T00:00:00.000Z");
      const expiredOidc = sampleRecord({ issuedVia: "oidc", expiresAt: new Date("2029-12-31T00:00:00.000Z") });
      const liveOidc = sampleRecord({ issuedVia: "oidc", expiresAt: new Date("2030-01-02T00:00:00.000Z") });
      const expiredCli = sampleRecord({ issuedVia: "cli", expiresAt: new Date("2029-12-31T00:00:00.000Z") });
      for (const r of [expiredOidc, liveOidc, expiredCli]) await store.insertToken(r);

      expect(await store.purgeExpiredOidcTokens(cutoff)).toBeGreaterThanOrEqual(1);
      expect(await store.findTokenByPublicId(expiredOidc.publicId)).toBeNull();
      expect(await store.findTokenByPublicId(liveOidc.publicId)).toEqual(liveOidc);
      expect(await store.findTokenByPublicId(expiredCli.publicId)).toEqual(expiredCli);
    });
  });
}

export { sampleAuthCode, samplePublisher as sampleTrustedPublisher, sampleRecord as sampleTokenRecord };

import type { AuthCodeRecord, AuthStore, TokenRecord, TrustedPublisherRecord } from "@minpm/storage-ports";
import { describe, expect, it } from "vitest";

export interface AuthStoreFixture {
  store: AuthStore;
  /** 발급 경로를 대신한다. 어댑터는 자기 저장소에 이 레코드를 기록하는 방법(D1이면 token-sql)을 제공한다. */
  seed(record: TokenRecord): Promise<void>;
  /** 운영자 CLI의 `minpm trust add`를 대신한다(D1이면 trust-sql). 붙은 id를 돌려준다. */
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

/** AuthStore 계약 (`storage-ports/src/auth-store.ts`). */
export function authStoreContract(
  label: string,
  createFixture: () => AuthStoreFixture | Promise<AuthStoreFixture>,
): void {
  describe(`AuthStore contract: ${label}`, () => {
    it("publicId로 레코드를 그대로 돌려준다", async () => {
      const { store, seed } = await createFixture();
      const record = sampleRecord();
      await seed(record);
      expect(await store.findTokenByPublicId(record.publicId)).toEqual(record);
    });

    it("패키지 제한이 없는 토큰은 grants가 null", async () => {
      const { store, seed } = await createFixture();
      const record = sampleRecord({ grants: null, label: null, subject: null });
      await seed(record);
      expect(await store.findTokenByPublicId(record.publicId)).toEqual(record);
    });

    it("회수된 토큰도 revokedAt과 함께 돌려준다 (판정은 호출자 몫)", async () => {
      const { store, seed } = await createFixture();
      const record = sampleRecord({ revokedAt: new Date("2026-01-02T00:00:00.000Z") });
      await seed(record);
      expect((await store.findTokenByPublicId(record.publicId))?.revokedAt).toEqual(record.revokedAt);
    });

    it("없는 publicId는 null", async () => {
      const { store } = await createFixture();
      expect(await store.findTokenByPublicId("does-not-exist")).toBeNull();
    });

    it("insertToken으로 넣은 토큰을 그대로 돌려준다", async () => {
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

    it("grants의 각 목록은 중복 없이 정렬되어 돌아온다", async () => {
      const { store } = await createFixture();
      const record = sampleRecord({ grants: { scopes: ["@b", "@a", "@b"], packages: ["z", "@x/y", "z"] } });
      await store.insertToken(record);
      expect((await store.findTokenByPublicId(record.publicId))?.grants).toEqual({
        scopes: ["@a", "@b"],
        packages: ["@x/y", "z"],
      });
    });

    it("빈 grants는 제한 없음(null)으로 바뀌지 않는다 (fail-closed)", async () => {
      const { store, seed } = await createFixture();
      const inserted = sampleRecord({ grants: { scopes: [], packages: [] } });
      await store.insertToken(inserted);
      expect((await store.findTokenByPublicId(inserted.publicId))?.grants).toEqual({ scopes: [], packages: [] });
      const seeded = sampleRecord({ grants: { scopes: [], packages: [] } });
      await seed(seeded);
      expect((await store.findTokenByPublicId(seeded.publicId))?.grants).toEqual({ scopes: [], packages: [] });
    });

    it("insertToken: 같은 publicId는 덮어쓰지 않고 던진다", async () => {
      const { store } = await createFixture();
      const record = sampleRecord();
      await store.insertToken(record);
      await expect(store.insertToken({ ...record, label: "other" })).rejects.toThrow();
      expect(await store.findTokenByPublicId(record.publicId)).toEqual(record);
    });

    it("auth code는 그대로 꺼내지고, 두 번째에는 null이다", async () => {
      const { store } = await createFixture();
      const code = sampleAuthCode();
      await store.saveAuthCode(code);
      expect(await store.takeAuthCode(code.codeHash)).toEqual(code);
      expect(await store.takeAuthCode(code.codeHash)).toBeNull();
    });

    it("같은 auth code를 동시에 꺼내도 하나만 받는다", async () => {
      const { store } = await createFixture();
      const code = sampleAuthCode();
      await store.saveAuthCode(code);
      const results = await Promise.all(Array.from({ length: 5 }, () => store.takeAuthCode(code.codeHash)));
      expect(results.filter((r) => r !== null)).toEqual([code]);
    });

    it("없는 auth code는 null이고, 다른 code를 꺼내지 않는다", async () => {
      const { store } = await createFixture();
      const code = sampleAuthCode();
      await store.saveAuthCode(code);
      expect(await store.takeAuthCode("f".repeat(64))).toBeNull();
      expect(await store.takeAuthCode(code.codeHash)).toEqual(code);
    });

    it("saveAuthCode: 같은 codeHash는 던진다", async () => {
      const { store } = await createFixture();
      const code = sampleAuthCode();
      await store.saveAuthCode(code);
      await expect(store.saveAuthCode({ ...code, subject: "other@example.com" })).rejects.toThrow();
    });

    it("신뢰 정책은 패키지 이름으로 모두 돌아오고, 다른 패키지의 정책은 섞이지 않는다", async () => {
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

    it("신뢰 정책이 없는 패키지는 빈 배열", async () => {
      const { store } = await createFixture();
      expect(await store.findTrustedPublishers(`@acme/none-${uniq()}`)).toEqual([]);
    });

    it("신뢰 정책 이름 비교는 대소문자를 구분한다", async () => {
      const { store, seedTrustedPublisher } = await createFixture();
      const packageName = `@acme/case-${uniq()}`;
      await seedTrustedPublisher(samplePublisher({ packageName }));
      expect(await store.findTrustedPublishers(packageName.toUpperCase())).toEqual([]);
    });

    it("같은 (issuer, jti)는 한 번만 쓸 수 있다", async () => {
      const { store } = await createFixture();
      const record = {
        issuer: "https://token.actions.githubusercontent.com",
        jti: `jti-${uniq()}`,
        expiresAt: new Date("2026-01-01T00:10:00.000Z"),
        usedAt: new Date("2026-01-01T00:00:00.000Z"),
      };
      expect(await store.useOidcJti(record)).toBe(true);
      expect(await store.useOidcJti(record)).toBe(false);
      // issuer가 다르면 다른 JWT다.
      expect(await store.useOidcJti({ ...record, issuer: "https://gitlab.com" })).toBe(true);
    });

    it("같은 jti를 동시에 써도 true는 하나뿐이다", async () => {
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

    it("purgeExpiredOidcTokens는 기준 시각까지 만료된 oidc 토큰만 지운다", async () => {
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

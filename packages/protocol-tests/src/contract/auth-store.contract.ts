import type { AuthCodeRecord, AuthStore, TokenRecord } from "@minpm/storage-ports";
import { describe, expect, it } from "vitest";

export interface AuthStoreFixture {
  store: AuthStore;
  /** 발급 경로를 대신한다. 어댑터는 자기 저장소에 이 레코드를 기록하는 방법(D1이면 token-sql)을 제공한다. */
  seed(record: TokenRecord): Promise<void>;
}

const sampleRecord = (overrides: Partial<TokenRecord> = {}): TokenRecord => ({
  publicId: `c${crypto.randomUUID().replaceAll("-", "").slice(0, 15)}`,
  tokenHash: "0".repeat(64),
  label: "ci",
  subject: "ops@example.com",
  issuedVia: "cli",
  permission: "publish",
  packageScopes: ["@acme"],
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

    it("scope 제한이 없는 토큰은 packageScopes가 null", async () => {
      const { store, seed } = await createFixture();
      const record = sampleRecord({ packageScopes: null, label: null, subject: null });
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
        sampleRecord({ issuedVia: "web", permission: "read", packageScopes: null }),
        sampleRecord({ label: null, subject: null }),
        sampleRecord({ packageScopes: [] }),
      ]) {
        await store.insertToken(record);
        expect(await store.findTokenByPublicId(record.publicId)).toEqual(record);
      }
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
  });
}

export { sampleAuthCode, sampleRecord as sampleTokenRecord };

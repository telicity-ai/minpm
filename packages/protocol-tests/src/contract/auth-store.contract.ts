import type { AuthStore, TokenRecord } from "@minpm/storage-ports";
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
  });
}

export { sampleRecord as sampleTokenRecord };

import type { AuthStore, TokenRecord } from "@minpm/storage-ports";

/** AuthStore 계약의 참조 구현. `add`는 발급 경로(CLI의 D1 쓰기)를 대신하는 테스트 도우미다. */
export class InMemoryAuthStore implements AuthStore {
  readonly #tokens = new Map<string, TokenRecord>();

  async findTokenByPublicId(publicId: string): Promise<TokenRecord | null> {
    return this.#tokens.get(publicId) ?? null;
  }

  async add(record: TokenRecord): Promise<void> {
    this.#tokens.set(record.publicId, record);
  }
}

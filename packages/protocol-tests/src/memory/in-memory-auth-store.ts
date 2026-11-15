import type { AuthCodeRecord, AuthStore, TokenRecord } from "@minpm/storage-ports";

/** AuthStore 계약의 참조 구현. `add`는 운영자 CLI의 D1 쓰기를 대신하는 테스트 도우미다. */
export class InMemoryAuthStore implements AuthStore {
  readonly #tokens = new Map<string, TokenRecord>();
  readonly #codes = new Map<string, AuthCodeRecord>();

  async findTokenByPublicId(publicId: string): Promise<TokenRecord | null> {
    return this.#tokens.get(publicId) ?? null;
  }

  async insertToken(record: TokenRecord): Promise<void> {
    if (this.#tokens.has(record.publicId)) {
      throw new Error(`token ${record.publicId} already exists`);
    }
    this.#tokens.set(record.publicId, structuredClone(record));
  }

  async saveAuthCode(record: AuthCodeRecord): Promise<void> {
    for (const [hash, code] of this.#codes) {
      if (code.expiresAt.getTime() <= record.createdAt.getTime()) {
        this.#codes.delete(hash);
      }
    }
    if (this.#codes.has(record.codeHash)) {
      throw new Error("auth code already exists");
    }
    this.#codes.set(record.codeHash, structuredClone(record));
  }

  async takeAuthCode(codeHash: string): Promise<AuthCodeRecord | null> {
    const record = this.#codes.get(codeHash);
    if (record === undefined) {
      return null;
    }
    this.#codes.delete(codeHash);
    return record;
  }

  async add(record: TokenRecord): Promise<void> {
    this.#tokens.set(record.publicId, record);
  }
}

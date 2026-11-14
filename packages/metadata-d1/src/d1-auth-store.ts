import type { AuthStore, TokenRecord } from "@minpm/storage-ports";

/**
 * D1 기반 AuthStore (ADR-06). `tokens` 테이블을 `public_id`로 조회한다. 패키지 테이블에는 닿지 않는다 (INV-4).
 *
 * TODO(M1): scopes_json을 파싱해 permission·packageScopes로 나누고 epoch ms 컬럼을 Date로 바꾼다.
 *   저장된 값이 깨져 있으면 null이 아니라 오류를 던진다(인증 쪽에서 401로 닫힌다).
 */
export class D1AuthStore implements AuthStore {
  // biome-ignore lint/correctness/noUnusedPrivateClassMembers: M1 구현에서 사용한다.
  readonly #db: D1Database;

  constructor(db: D1Database) {
    this.#db = db;
  }

  async findTokenByPublicId(_publicId: string): Promise<TokenRecord | null> {
    throw new Error("D1AuthStore.findTokenByPublicId is not implemented yet");
  }
}

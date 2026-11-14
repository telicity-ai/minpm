import type {
  MetadataStore,
  PackageMetadata,
  PublishCommit,
  PublishReservation,
  Reservation,
  TagUpdate,
  VersionRecord,
} from "@minpm/storage-ports";

/**
 * D1 기반 MetadataStore (§2.3, §3.2).
 *
 * 계약은 `storage-ports/src/metadata-store.ts`, 검증은 `metadataStoreContract`다.
 *
 * TODO(M1): reserveVersion/commitVersion은 D1 batch(원자 트랜잭션)로 구현한다 (R9).
 *   UNIQUE(package_id, version) 위반은 VersionConflictError로 변환한다.
 *   임대 만료 STAGING·FAILED 행의 인수(takeover)도 한 문장의 조건부 UPDATE로 처리해 동시 호출에서 하나만 이기게 한다.
 */
export class D1MetadataStore implements MetadataStore {
  // biome-ignore lint/correctness/noUnusedPrivateClassMembers: M1 구현에서 사용한다.
  readonly #db: D1Database;

  constructor(db: D1Database) {
    this.#db = db;
  }

  async reserveVersion(_input: PublishReservation): Promise<Reservation> {
    throw new Error("D1MetadataStore.reserveVersion is not implemented yet");
  }

  async commitVersion(_input: PublishCommit): Promise<void> {
    throw new Error("D1MetadataStore.commitVersion is not implemented yet");
  }

  async resolvePackage(_name: string): Promise<PackageMetadata | null> {
    throw new Error("D1MetadataStore.resolvePackage is not implemented yet");
  }

  async resolveVersion(_name: string, _version: string): Promise<VersionRecord | null> {
    throw new Error("D1MetadataStore.resolveVersion is not implemented yet");
  }

  async updateTag(_input: TagUpdate): Promise<void> {
    throw new Error("D1MetadataStore.updateTag is not implemented yet");
  }
}

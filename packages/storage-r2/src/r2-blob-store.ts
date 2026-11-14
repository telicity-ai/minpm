import type { BlobAttrs, BlobHead, BlobStore, ByteRange, PutResult, StoredBlob } from "@minpm/storage-ports";

/**
 * Workers R2 binding 기반 BlobStore (§2.3).
 *
 * 계약은 `storage-ports/src/blob-store.ts`, 검증은 `blobStoreContract`다.
 *
 * TODO(M1): putIfAbsent는 R2 조건부 쓰기(`onlyIf: { etagDoesNotMatch: "*" }`)로 구현하고, 무결성 값은 customMetadata에 기록한다 (R8, R10).
 *   본문 SHA-512는 R2 put의 `sha512` 옵션으로 검증하고, 불일치는 BlobIntegrityError로 바꾼다.
 */
export class R2BindingBlobStore implements BlobStore {
  // biome-ignore lint/correctness/noUnusedPrivateClassMembers: M1 구현에서 사용한다.
  readonly #bucket: R2Bucket;

  constructor(bucket: R2Bucket) {
    this.#bucket = bucket;
  }

  async putIfAbsent(_key: string, _body: Uint8Array, _attrs: BlobAttrs): Promise<PutResult> {
    throw new Error("R2BindingBlobStore.putIfAbsent is not implemented yet");
  }

  async get(_key: string, _range?: ByteRange): Promise<StoredBlob | null> {
    throw new Error("R2BindingBlobStore.get is not implemented yet");
  }

  async head(_key: string): Promise<BlobHead | null> {
    throw new Error("R2BindingBlobStore.head is not implemented yet");
  }

  async delete(_key: string): Promise<void> {
    throw new Error("R2BindingBlobStore.delete is not implemented yet");
  }
}

/**
 * tarball 원본 바이트를 저장하는 불변 객체 저장소 계약 (§2.3, §3.1).
 *
 * - 키는 registry-core가 정한다(`blobs/sha512/<hex>.tgz`). 어댑터는 키를 해석하지 않고 그대로 쓴다.
 *   같은 키의 내용은 바뀌지 않는다 (키가 원본 바이트의 SHA-512이므로).
 * - 이 계약은 `@minpm/protocol-tests/contract`의 `blobStoreContract`가 검증한다. 어댑터는 그 스위트를 통과해야 한다.
 * - delete는 참조 확인과 보존 기간을 거친 유지보수 작업에서만 호출한다 (INV-6). 게시·조회 경로는 부르지 않는다.
 */
export interface BlobStore {
  /**
   * 조건부 생성.
   *
   * - 키가 없으면 저장하고 `created`를 돌려준다.
   * - 키가 이미 있으면 덮어쓰지 않고 기존 객체의 head와 함께 `exists`를 돌려준다. 호출자가 head를 검증한다.
   * - 같은 키로 동시에 호출하면 정확히 하나만 `created`다. 나머지는 `exists`다.
   * - body의 바이트 수가 `attrs.sizeBytes`와, SHA-512가 `attrs.integrity`와 다르면 아무것도 쓰지 않고 BlobIntegrityError를 던진다.
   *   이 검사는 키가 이미 있는 경우에도 한다 (잘못된 입력을 `exists`로 덮어 숨기지 않는다).
   * - 저장 시 `attrs.integrity`를 객체 메타데이터에 기록해 head()가 돌려줄 수 있어야 한다.
   */
  putIfAbsent(key: string, body: Uint8Array, attrs: BlobAttrs): Promise<PutResult>;
  /** 없으면 null. range를 주면 그 범위만 담긴 body와 실제 범위를 돌려준다. */
  get(key: string, range?: ByteRange): Promise<StoredBlob | null>;
  /** 없으면 null. */
  head(key: string): Promise<BlobHead | null>;
  /** maintenance only. 없는 키는 오류 없이 끝난다 (멱등). */
  delete(key: string): Promise<void>;
}

export interface BlobAttrs {
  /** SRI 형식 SHA-512 무결성 값 (`sha512-<base64>`) */
  integrity: string;
  sizeBytes: number;
  contentType?: string;
}

export interface BlobHead {
  key: string;
  sizeBytes: number;
  etag: string;
  /** 저장 시 기록한 무결성 값. 기존 객체 검증(§5.1 Store)에 쓴다. 기록이 없으면 null. */
  integrity: string | null;
  uploadedAt: Date;
}

export interface StoredBlob extends BlobHead {
  body: ReadableStream<Uint8Array>;
  /** Range 요청이었다면 실제로 반환한 범위 */
  range?: { offset: number; length: number };
}

export type PutResult =
  | { status: "created"; head: BlobHead }
  /** 같은 키가 이미 있었다. 호출자는 head의 무결성·크기를 검증해야 한다. */
  | { status: "exists"; head: BlobHead };

/** HTTP Range와 같은 의미. 범위가 객체 크기를 넘으면 객체 끝까지로 줄인다. */
export type ByteRange = { offset: number; length?: number } | { suffix: number };

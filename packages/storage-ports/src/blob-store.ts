/**
 * tarball 원본 바이트를 저장하는 불변 객체 저장소 계약 (§2.3, §3.1).
 *
 * - 객체 키는 압축 tarball 원본 바이트의 SHA-512로 정해지므로 같은 키의 내용은 바뀌지 않는다.
 * - putIfAbsent는 조건부 생성이다. 이미 있으면 덮어쓰지 않고 기존 객체 정보를 돌려준다.
 * - delete는 참조 확인과 보존 기간을 거친 유지보수 작업에서만 호출한다 (INV-6).
 */
export interface BlobStore {
  putIfAbsent(key: string, body: ReadableStream<Uint8Array>, attrs: BlobAttrs): Promise<PutResult>;
  get(key: string, range?: ByteRange): Promise<StoredBlob | null>;
  head(key: string): Promise<BlobHead | null>;
  /** maintenance only */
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
  /** 저장 시 기록한 무결성 값. 기존 객체 검증(§5.1 Store)에 쓴다. */
  integrity: string | null;
  uploadedAt: Date;
}

export interface StoredBlob extends BlobHead {
  body: ReadableStream<Uint8Array>;
  /** Range 요청이었다면 실제로 반환한 범위 */
  range?: ByteRange;
}

export type PutResult =
  | { status: "created"; head: BlobHead }
  /** 같은 키가 이미 있었다. 호출자는 head의 무결성·크기를 검증해야 한다. */
  | { status: "exists"; head: BlobHead };

export type ByteRange = { offset: number; length?: number } | { suffix: number };

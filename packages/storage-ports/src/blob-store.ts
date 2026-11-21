/**
 * Immutable object-store contract for tarball bytes (§2.3, §3.1).
 *
 * - registry-core chooses the key (`blobs/sha512/<hex>.tgz`). Adapters use the key as-is and do not interpret it.
 *   Content at a key does not change (the key is the SHA-512 of the original bytes).
 * - This contract is verified by `blobStoreContract` in `@minpm/protocol-tests/contract`. Adapters must pass that suite.
 * - delete is called only from maintenance after a reference check and retention period (INV-6). Publish and read paths do not call it.
 */
export interface BlobStore {
  /**
   * Conditional create.
   *
   * - If the key is missing, store it and return `created`.
   * - If the key exists, do not overwrite; return `exists` with the existing object's head. The caller verifies the head.
   * - Concurrent calls for the same key yield exactly one `created`. The rest are `exists`.
   * - If the body's byte length differs from `attrs.sizeBytes`, or its SHA-512 from `attrs.integrity`, write nothing and throw BlobIntegrityError.
   *   This check runs even when the key already exists (do not hide a bad input behind `exists`).
   * - On store, record `attrs.integrity` in object metadata so head() can return it.
   */
  putIfAbsent(key: string, body: Uint8Array, attrs: BlobAttrs): Promise<PutResult>;
  /** Null if missing. With a range, return a body of only that range and the range actually returned. */
  get(key: string, range?: ByteRange): Promise<StoredBlob | null>;
  /** Null if missing. */
  head(key: string): Promise<BlobHead | null>;
  /** maintenance only. A missing key finishes without error (idempotent). */
  delete(key: string): Promise<void>;
}

export interface BlobAttrs {
  /** SRI SHA-512 integrity (`sha512-<base64>`) */
  integrity: string;
  sizeBytes: number;
  contentType?: string;
}

export interface BlobHead {
  key: string;
  sizeBytes: number;
  etag: string;
  /** Integrity recorded at store time. Used to verify an existing object (§5.1 Store). Null if not recorded. */
  integrity: string | null;
  uploadedAt: Date;
}

export interface StoredBlob extends BlobHead {
  body: ReadableStream<Uint8Array>;
  /** Range actually returned, if this was a Range request */
  range?: { offset: number; length: number };
}

export type PutResult =
  | { status: "created"; head: BlobHead }
  /** The same key already existed. The caller must verify the head's integrity and size. */
  | { status: "exists"; head: BlobHead };

/** Same meaning as an HTTP Range. A range past the object size is clamped to the end of the object. */
export type ByteRange = { offset: number; length?: number } | { suffix: number };

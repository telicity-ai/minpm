import {
  type BlobAttrs,
  type BlobHead,
  BlobIntegrityError,
  type BlobStore,
  type ByteRange,
  type PutResult,
  type StoredBlob,
} from "@minpm/storage-ports";

/** Max retries when a conditional put fails because the object was deleted in between */
const MAX_PUT_ATTEMPTS = 3;

/**
 * BlobStore on the Workers R2 binding (§2.3).
 *
 * Contract: `storage-ports/src/blob-store.ts`. Verified by `blobStoreContract`.
 *
 * - putIfAbsent: check size and SHA-512 locally before calling R2. When the key already exists, R2 does not
 *   guarantee whether the condition check or the hash check runs first. Then create atomically with
 *   `onlyIf: { etagDoesNotMatch: "*" }` (a failed condition is `null`) and record integrity in customMetadata.
 * - Also pass the `sha512` option so the store re-checks the bytes it received. If that check fails it is a transport or
 *   storage failure, not a bad input, so throw it as-is instead of BlobIntegrityError.
 */
export class R2BindingBlobStore implements BlobStore {
  readonly #bucket: R2Bucket;

  constructor(bucket: R2Bucket) {
    this.#bucket = bucket;
  }

  async putIfAbsent(key: string, body: Uint8Array, attrs: BlobAttrs): Promise<PutResult> {
    if (body.byteLength !== attrs.sizeBytes) {
      throw new BlobIntegrityError(key, `size ${body.byteLength} does not match ${attrs.sizeBytes}`);
    }
    const digest = await crypto.subtle.digest("SHA-512", body as Uint8Array<ArrayBuffer>);
    if (toSri(digest) !== attrs.integrity) {
      throw new BlobIntegrityError(key, "sha512 does not match");
    }

    for (let attempt = 0; attempt < MAX_PUT_ATTEMPTS; attempt++) {
      const created = await this.#bucket.put(key, body, {
        onlyIf: { etagDoesNotMatch: "*" },
        sha512: digest,
        customMetadata: { integrity: attrs.integrity },
        ...(attrs.contentType ? { httpMetadata: { contentType: attrs.contentType } } : {}),
      });
      if (created) {
        return { status: "created", head: toHead(created) };
      }
      const existing = await this.#bucket.head(key);
      if (existing) {
        return { status: "exists", head: toHead(existing) };
      }
      // The condition failed, but the object was deleted in between. Retry from the start.
    }
    throw new Error(`blob ${key}: conditional put kept failing while the object was deleted concurrently`);
  }

  async get(key: string, range?: ByteRange): Promise<StoredBlob | null> {
    if (!range) {
      const object = await this.#bucket.get(key);
      return object ? { ...toHead(object), body: object.body } : null;
    }
    // R2 errors on a range past the object size, but the port contract clamps to the end.
    // So each range request heads the size first and computes the range itself (blobs are immutable, so the size does not change).
    const head = await this.#bucket.head(key);
    if (!head) {
      return null;
    }
    const resolved = resolveRange(head.size, range);
    if (resolved.length === 0) {
      return { ...toHead(head), body: emptyStream(), range: resolved };
    }
    const object = await this.#bucket.get(key, { range: resolved });
    return object ? { ...toHead(object), body: object.body, range: resolved } : null;
  }

  async head(key: string): Promise<BlobHead | null> {
    const object = await this.#bucket.head(key);
    return object ? toHead(object) : null;
  }

  async delete(key: string): Promise<void> {
    await this.#bucket.delete(key);
  }
}

function toHead(object: R2Object): BlobHead {
  return {
    key: object.key,
    sizeBytes: object.size,
    etag: object.httpEtag,
    integrity: object.customMetadata?.integrity ?? null,
    uploadedAt: object.uploaded,
  };
}

function resolveRange(size: number, range: ByteRange): { offset: number; length: number } {
  if ("suffix" in range) {
    const length = Math.min(range.suffix, size);
    return { offset: size - length, length };
  }
  const offset = Math.min(range.offset, size);
  const length = Math.min(range.length ?? size - offset, size - offset);
  return { offset, length };
}

function emptyStream(): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.close();
    },
  });
}

function toSri(digest: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(digest)) {
    binary += String.fromCharCode(byte);
  }
  return `sha512-${btoa(binary)}`;
}

import {
  type BlobAttrs,
  type BlobHead,
  BlobIntegrityError,
  type BlobStore,
  type ByteRange,
  type PutResult,
  type StoredBlob,
} from "@minpm/storage-ports";

/** 조건부 put이 실패했는데 그 사이 객체가 지워지는 경쟁이 반복될 때 put을 다시 시도하는 최대 횟수 */
const MAX_PUT_ATTEMPTS = 3;

/**
 * Workers R2 binding 기반 BlobStore (§2.3).
 *
 * 계약은 `storage-ports/src/blob-store.ts`, 검증은 `blobStoreContract`다.
 *
 * - putIfAbsent: 크기·SHA-512는 R2를 부르기 전에 직접 검사한다. 키가 이미 있을 때 R2가 조건 검사와 해시 검증 중
 *   무엇을 먼저 하는지 보장되지 않기 때문이다. 그 뒤 `onlyIf: { etagDoesNotMatch: "*" }`로 원자적으로 생성하고
 *   (조건 실패는 `null`), 무결성 값은 customMetadata에 기록한다.
 * - R2에 `sha512` 옵션도 함께 넘겨 저장소가 받은 바이트를 다시 검증하게 한다. 이 검증이 실패하면 입력 오류가 아니라
 *   전송·저장 장애이므로 BlobIntegrityError로 바꾸지 않고 그대로 던진다.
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
      // 조건이 실패했지만 그 사이 객체가 지워졌다. 처음부터 다시 시도한다.
    }
    throw new Error(`blob ${key}: conditional put kept failing while the object was deleted concurrently`);
  }

  async get(key: string, range?: ByteRange): Promise<StoredBlob | null> {
    if (!range) {
      const object = await this.#bucket.get(key);
      return object ? { ...toHead(object), body: object.body } : null;
    }
    // R2는 객체 크기를 벗어난 범위에 오류를 던지지만 포트 계약은 끝까지로 줄이는 것이다.
    // 그래서 범위 요청마다 head로 크기를 먼저 얻어 직접 계산한다 (blob은 불변이라 크기가 달라지지 않는다).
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

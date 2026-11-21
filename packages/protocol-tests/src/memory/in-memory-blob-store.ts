import {
  type BlobAttrs,
  type BlobHead,
  BlobIntegrityError,
  type BlobStore,
  type ByteRange,
  type PutResult,
  type StoredBlob,
} from "@minpm/storage-ports";

interface Entry {
  bytes: Uint8Array;
  head: BlobHead;
}

/** Reference implementation of the BlobStore contract. Lets usecase tests run without waiting for an R2 adapter. */
export class InMemoryBlobStore implements BlobStore {
  readonly #entries = new Map<string, Entry>();
  #etagSeq = 0;

  async putIfAbsent(key: string, body: Uint8Array, attrs: BlobAttrs): Promise<PutResult> {
    if (body.byteLength !== attrs.sizeBytes) {
      throw new BlobIntegrityError(key, `size ${body.byteLength} does not match ${attrs.sizeBytes}`);
    }
    const actual = await sha512Sri(body);
    if (actual !== attrs.integrity) {
      throw new BlobIntegrityError(key, "sha512 does not match");
    }
    const existing = this.#entries.get(key);
    if (existing) {
      return { status: "exists", head: existing.head };
    }
    const head: BlobHead = {
      key,
      sizeBytes: body.byteLength,
      etag: `"etag-${++this.#etagSeq}"`,
      integrity: attrs.integrity,
      uploadedAt: new Date(),
    };
    this.#entries.set(key, { bytes: body.slice(), head });
    return { status: "created", head };
  }

  async get(key: string, range?: ByteRange): Promise<StoredBlob | null> {
    const entry = this.#entries.get(key);
    if (!entry) {
      return null;
    }
    const size = entry.bytes.byteLength;
    const resolved = resolveRange(size, range);
    const bytes = entry.bytes.slice(resolved.offset, resolved.offset + resolved.length);
    return {
      ...entry.head,
      body: new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes);
          controller.close();
        },
      }),
      ...(range ? { range: resolved } : {}),
    };
  }

  async head(key: string): Promise<BlobHead | null> {
    return this.#entries.get(key)?.head ?? null;
  }

  async delete(key: string): Promise<void> {
    this.#entries.delete(key);
  }

  /** Test helper: stored keys */
  keys(): string[] {
    return [...this.#entries.keys()];
  }
}

function resolveRange(size: number, range: ByteRange | undefined): { offset: number; length: number } {
  if (!range) {
    return { offset: 0, length: size };
  }
  if ("suffix" in range) {
    const length = Math.min(range.suffix, size);
    return { offset: size - length, length };
  }
  const offset = Math.min(range.offset, size);
  const length = Math.min(range.length ?? size - offset, size - offset);
  return { offset, length };
}

/** `sha512-<base64>` (SRI) */
export async function sha512Sri(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-512", bytes as Uint8Array<ArrayBuffer>));
  let binary = "";
  for (const byte of digest) {
    binary += String.fromCharCode(byte);
  }
  return `sha512-${btoa(binary)}`;
}

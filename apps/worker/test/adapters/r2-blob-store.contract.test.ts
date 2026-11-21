import { env } from "cloudflare:workers";
import { blobStoreContract } from "@minpm/protocol-tests/contract";
import { R2BindingBlobStore } from "@minpm/storage-r2";
import { describe, expect, it } from "vitest";

blobStoreContract("r2", () => new R2BindingBlobStore(env.BLOBS));

const uniqueKey = () => `blobs/sha512/adapter-${crypto.randomUUID()}.tgz`;
const encode = (text: string) => new TextEncoder().encode(text);
const digestOf = (bytes: Uint8Array) => crypto.subtle.digest("SHA-512", bytes as Uint8Array<ArrayBuffer>);

async function sri(bytes: Uint8Array): Promise<string> {
  return `sha512-${btoa(String.fromCharCode(...new Uint8Array(await digestOf(bytes))))}`;
}

async function sample(text: string, contentType?: string) {
  const bytes = encode(text);
  return {
    bytes,
    attrs: { integrity: await sri(bytes), sizeBytes: bytes.byteLength, ...(contentType ? { contentType } : {}) },
  };
}

async function readText(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(stream).text();
}

// R2 binding (Miniflare) behavior the adapter relies on. If it changes, the adapter needs another look.
// - A conditional put (etagDoesNotMatch "*") is null with no exception on an existing key and keeps the existing object.
// - A correct sha512 option is accepted and recorded in checksums; a mismatch is rejected.
// - httpEtag is the etag wrapped in quotes.
describe("R2 binding behavior the adapter depends on", () => {
  it("onlyIf etagDoesNotMatch '*' put on an existing key is null with no exception and leaves the object as it was", async () => {
    const key = uniqueKey();
    expect(await env.BLOBS.put(key, encode("first"), { onlyIf: { etagDoesNotMatch: "*" } })).not.toBeNull();
    const second = await env.BLOBS.put(key, encode("second"), { onlyIf: { etagDoesNotMatch: "*" } });
    expect(second).toBeNull();
    expect(await (await env.BLOBS.get(key))?.text()).toBe("first");
  });

  it("put is rejected and nothing is written when sha512 does not match the body (the storage-side second check is actually enforced)", async () => {
    const key = uniqueKey();
    await expect(env.BLOBS.put(key, encode("body"), { sha512: await digestOf(encode("other")) })).rejects.toThrow();
    expect(await env.BLOBS.head(key)).toBeNull();
  });

  it("a correct sha512 (ArrayBuffer) succeeds and is recorded in head checksums", async () => {
    const key = uniqueKey();
    const bytes = encode("body");
    const digest = await digestOf(bytes);
    await env.BLOBS.put(key, bytes, { sha512: digest });
    const head = await env.BLOBS.head(key);
    const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    expect(head?.checksums.toJSON().sha512).toBe(hex);
  });

  it("httpEtag is the etag wrapped in quotes", async () => {
    const key = uniqueKey();
    const object = await env.BLOBS.put(key, encode("body"));
    expect(object?.httpEtag).toBe(`"${object?.etag}"`);
  });
});

describe("R2BindingBlobStore", () => {
  const store = () => new R2BindingBlobStore(env.BLOBS);

  it("records the integrity value in R2 customMetadata", async () => {
    const key = uniqueKey();
    const { bytes, attrs } = await sample("metadata");
    await store().putIfAbsent(key, bytes, attrs);
    expect((await env.BLOBS.head(key))?.customMetadata).toEqual({ integrity: attrs.integrity });
  });

  it("records contentType in httpMetadata", async () => {
    const key = uniqueKey();
    const { bytes, attrs } = await sample("typed", "application/gzip");
    await store().putIfAbsent(key, bytes, attrs);
    expect((await env.BLOBS.head(key))?.httpMetadata?.contentType).toBe("application/gzip");
  });

  it("etag is a quoted form that can be used as an HTTP header as-is", async () => {
    const key = uniqueKey();
    const { bytes, attrs } = await sample("etag");
    const result = await store().putIfAbsent(key, bytes, attrs);
    expect(result.head.etag).toMatch(/^".+"$/);
    expect((await store().head(key))?.etag).toBe(result.head.etag);
  });

  it("bad input throws BlobIntegrityError without touching the existing object, even when the key already exists", async () => {
    const key = uniqueKey();
    const first = await sample("first");
    await store().putIfAbsent(key, first.bytes, first.attrs);
    const other = await sample("second");
    await expect(
      store().putIfAbsent(key, other.bytes, { ...other.attrs, integrity: first.attrs.integrity }),
    ).rejects.toMatchObject({ name: "BlobIntegrityError" });
    expect((await store().head(key))?.integrity).toBe(first.attrs.integrity);
  });

  it("a range past the object size shrinks to the end", async () => {
    const key = uniqueKey();
    const { bytes, attrs } = await sample("0123456789");
    await store().putIfAbsent(key, bytes, attrs);

    const over = await store().get(key, { offset: 8, length: 100 });
    expect(over?.range).toEqual({ offset: 8, length: 2 });
    expect(await readText((over as NonNullable<typeof over>).body)).toBe("89");

    const suffix = await store().get(key, { suffix: 100 });
    expect(suffix?.range).toEqual({ offset: 0, length: 10 });
    expect(await readText((suffix as NonNullable<typeof suffix>).body)).toBe("0123456789");
  });

  it("an offset at or past the size returns an empty body of length 0", async () => {
    const key = uniqueKey();
    const { bytes, attrs } = await sample("0123456789");
    await store().putIfAbsent(key, bytes, attrs);
    for (const offset of [10, 50]) {
      const blob = await store().get(key, { offset });
      expect(blob?.range).toEqual({ offset: 10, length: 0 });
      expect(await readText((blob as NonNullable<typeof blob>).body)).toBe("");
    }
  });

  it("a ranged get of a missing key is null", async () => {
    expect(await store().get(uniqueKey(), { offset: 0, length: 4 })).toBeNull();
  });

  it("a get with no range does not set a range field", async () => {
    const key = uniqueKey();
    const { bytes, attrs } = await sample("whole");
    await store().putIfAbsent(key, bytes, attrs);
    const blob = await store().get(key);
    expect(blob).not.toBeNull();
    expect(blob).not.toHaveProperty("range");
  });

  it("a zero-length range returns an empty body and a range of length 0", async () => {
    const key = uniqueKey();
    const { bytes, attrs } = await sample("0123456789");
    await store().putIfAbsent(key, bytes, attrs);

    const zeroLength = await store().get(key, { offset: 0, length: 0 });
    expect(zeroLength?.range).toEqual({ offset: 0, length: 0 });
    expect(await readText((zeroLength as NonNullable<typeof zeroLength>).body)).toBe("");

    const zeroSuffix = await store().get(key, { suffix: 0 });
    expect(zeroSuffix?.range).toEqual({ offset: 10, length: 0 });
    expect(await readText((zeroSuffix as NonNullable<typeof zeroSuffix>).body)).toBe("");
  });

  it("stores and reads a 0-byte object too", async () => {
    const key = uniqueKey();
    const { bytes, attrs } = await sample("");
    const result = await store().putIfAbsent(key, bytes, attrs);
    expect(result.status).toBe("created");
    expect(result.head.sizeBytes).toBe(0);

    const whole = await store().get(key);
    expect(await readText((whole as NonNullable<typeof whole>).body)).toBe("");
    for (const range of [{ offset: 0 }, { suffix: 5 }]) {
      const blob = await store().get(key, range);
      expect(blob?.range).toEqual({ offset: 0, length: 0 });
      expect(await readText((blob as NonNullable<typeof blob>).body)).toBe("");
    }
  });
});

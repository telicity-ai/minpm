import { type BlobAttrs, BlobIntegrityError, type BlobStore } from "@minpm/storage-ports";
import { describe, expect, it } from "vitest";
import { sha512Sri } from "../memory/in-memory-blob-store.ts";

async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function sample(text: string): Promise<{ bytes: Uint8Array; attrs: BlobAttrs }> {
  const bytes = new TextEncoder().encode(text);
  return { bytes, attrs: { integrity: await sha512Sri(bytes), sizeBytes: bytes.byteLength } };
}

const uniqueKey = () => `blobs/sha512/contract-${crypto.randomUUID()}.tgz`;

/**
 * BlobStore contract (`storage-ports/src/blob-store.ts`). Every adapter must pass it.
 * Adapters may share a store, so each test uses a fresh key.
 */
export function blobStoreContract(label: string, createStore: () => BlobStore | Promise<BlobStore>): void {
  describe(`BlobStore contract: ${label}`, () => {
    it("an unknown key is null for both get and head", async () => {
      const store = await createStore();
      const key = uniqueKey();
      expect(await store.get(key)).toBeNull();
      expect(await store.head(key)).toBeNull();
    });

    it("putIfAbsent stores a new key as created and records the integrity on head", async () => {
      const store = await createStore();
      const key = uniqueKey();
      const { bytes, attrs } = await sample("hello tarball");
      const result = await store.putIfAbsent(key, bytes, attrs);
      expect(result.status).toBe("created");
      expect(result.head).toMatchObject({ key, sizeBytes: bytes.byteLength, integrity: attrs.integrity });
      const head = await store.head(key);
      expect(head).toMatchObject({ key, sizeBytes: bytes.byteLength, integrity: attrs.integrity });
      expect(head?.etag).toBeTruthy();
      const blob = await store.get(key);
      expect(await readAll((blob as NonNullable<typeof blob>).body)).toEqual(bytes);
    });

    it("an existing key is not overwritten and returns exists with the original head", async () => {
      const store = await createStore();
      const key = uniqueKey();
      const first = await sample("first");
      const second = await sample("second");
      const created = await store.putIfAbsent(key, first.bytes, first.attrs);
      const again = await store.putIfAbsent(key, second.bytes, second.attrs);
      expect(created.status).toBe("created");
      expect(again.status).toBe("exists");
      expect(again.head.integrity).toBe(first.attrs.integrity);
      const blob = await store.get(key);
      expect(await readAll((blob as NonNullable<typeof blob>).body)).toEqual(first.bytes);
    });

    it("concurrent putIfAbsent of the same key yields exactly one created", async () => {
      const store = await createStore();
      const key = uniqueKey();
      const { bytes, attrs } = await sample("race");
      const results = await Promise.all(Array.from({ length: 8 }, () => store.putIfAbsent(key, bytes, attrs)));
      expect(results.filter((r) => r.status === "created")).toHaveLength(1);
    });

    it("a size or SHA-512 that differs from attrs throws BlobIntegrityError and writes nothing (INV-2)", async () => {
      const store = await createStore();
      const key = uniqueKey();
      const { bytes, attrs } = await sample("integrity");
      await expect(store.putIfAbsent(key, bytes, { ...attrs, sizeBytes: attrs.sizeBytes + 1 })).rejects.toThrow(
        BlobIntegrityError,
      );
      const other = await sample("different bytes");
      await expect(store.putIfAbsent(key, bytes, { ...attrs, integrity: other.attrs.integrity })).rejects.toThrow(
        BlobIntegrityError,
      );
      expect(await store.head(key)).toBeNull();
    });

    it("bad input is BlobIntegrityError even when the key already exists", async () => {
      const store = await createStore();
      const key = uniqueKey();
      const { bytes, attrs } = await sample("existing");
      await store.putIfAbsent(key, bytes, attrs);
      const other = await sample("other");
      await expect(store.putIfAbsent(key, other.bytes, { ...other.attrs, sizeBytes: 1 })).rejects.toThrow(
        BlobIntegrityError,
      );
    });

    it("get supports Range (offset/length, suffix) and returns the actual range", async () => {
      const store = await createStore();
      const key = uniqueKey();
      const { bytes, attrs } = await sample("0123456789");
      await store.putIfAbsent(key, bytes, attrs);

      const middle = await store.get(key, { offset: 2, length: 3 });
      expect(middle?.range).toEqual({ offset: 2, length: 3 });
      expect(new TextDecoder().decode(await readAll((middle as NonNullable<typeof middle>).body))).toBe("234");

      const suffix = await store.get(key, { suffix: 4 });
      expect(suffix?.range).toEqual({ offset: 6, length: 4 });
      expect(new TextDecoder().decode(await readAll((suffix as NonNullable<typeof suffix>).body))).toBe("6789");

      const open = await store.get(key, { offset: 8 });
      expect(new TextDecoder().decode(await readAll((open as NonNullable<typeof open>).body))).toBe("89");
    });

    it("delete removes the object and finishes without error on an unknown key (idempotent)", async () => {
      const store = await createStore();
      const key = uniqueKey();
      const { bytes, attrs } = await sample("to delete");
      await store.putIfAbsent(key, bytes, attrs);
      await store.delete(key);
      expect(await store.head(key)).toBeNull();
      await expect(store.delete(key)).resolves.toBeUndefined();
    });
  });
}

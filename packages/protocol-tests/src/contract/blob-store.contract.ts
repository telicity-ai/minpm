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
 * BlobStore 계약 (`storage-ports/src/blob-store.ts`). 모든 어댑터가 통과해야 한다.
 * 어댑터가 공유 저장소를 쓰므로 키는 테스트마다 새로 만든다.
 */
export function blobStoreContract(label: string, createStore: () => BlobStore | Promise<BlobStore>): void {
  describe(`BlobStore contract: ${label}`, () => {
    it("없는 키는 get·head 모두 null", async () => {
      const store = await createStore();
      const key = uniqueKey();
      expect(await store.get(key)).toBeNull();
      expect(await store.head(key)).toBeNull();
    });

    it("putIfAbsent는 새 키를 created로 저장하고 head에 무결성 값을 기록한다", async () => {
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

    it("이미 있는 키는 덮어쓰지 않고 exists와 기존 head를 돌려준다", async () => {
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

    it("같은 키 동시 putIfAbsent에서 created는 정확히 하나", async () => {
      const store = await createStore();
      const key = uniqueKey();
      const { bytes, attrs } = await sample("race");
      const results = await Promise.all(Array.from({ length: 8 }, () => store.putIfAbsent(key, bytes, attrs)));
      expect(results.filter((r) => r.status === "created")).toHaveLength(1);
    });

    it("크기나 SHA-512가 attrs와 다르면 BlobIntegrityError를 던지고 아무것도 쓰지 않는다 (INV-2)", async () => {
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

    it("키가 이미 있어도 잘못된 입력은 BlobIntegrityError", async () => {
      const store = await createStore();
      const key = uniqueKey();
      const { bytes, attrs } = await sample("existing");
      await store.putIfAbsent(key, bytes, attrs);
      const other = await sample("other");
      await expect(store.putIfAbsent(key, other.bytes, { ...other.attrs, sizeBytes: 1 })).rejects.toThrow(
        BlobIntegrityError,
      );
    });

    it("get은 Range(offset/length, suffix)를 지원하고 실제 범위를 돌려준다", async () => {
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

    it("delete는 객체를 지우고, 없는 키에도 오류 없이 끝난다 (멱등)", async () => {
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

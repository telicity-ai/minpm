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

// 어댑터가 기대는 R2 바인딩(Miniflare) 동작. 달라지면 어댑터를 다시 검토해야 한다.
// - 조건부 put(etagDoesNotMatch "*")은 기존 키에서 예외 없이 null이고 기존 객체를 보존한다.
// - sha512 옵션은 올바른 값이면 수락되고 checksums에 기록되며, 불일치하면 거부된다.
// - httpEtag는 etag를 따옴표로 감싼 값이다.
describe("어댑터가 의존하는 R2 바인딩 동작", () => {
  it("이미 있는 키에 onlyIf etagDoesNotMatch '*' put은 예외 없이 null이고 기존 객체는 그대로다", async () => {
    const key = uniqueKey();
    expect(await env.BLOBS.put(key, encode("first"), { onlyIf: { etagDoesNotMatch: "*" } })).not.toBeNull();
    const second = await env.BLOBS.put(key, encode("second"), { onlyIf: { etagDoesNotMatch: "*" } });
    expect(second).toBeNull();
    expect(await (await env.BLOBS.get(key))?.text()).toBe("first");
  });

  it("sha512가 본문과 다르면 put이 거부되고 아무것도 기록되지 않는다 (저장소 쪽 두 번째 방어가 실제로 강제된다)", async () => {
    const key = uniqueKey();
    await expect(env.BLOBS.put(key, encode("body"), { sha512: await digestOf(encode("other")) })).rejects.toThrow();
    expect(await env.BLOBS.head(key)).toBeNull();
  });

  it("올바른 sha512(ArrayBuffer)는 성공하고 head의 checksums에 기록된다", async () => {
    const key = uniqueKey();
    const bytes = encode("body");
    const digest = await digestOf(bytes);
    await env.BLOBS.put(key, bytes, { sha512: digest });
    const head = await env.BLOBS.head(key);
    const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    expect(head?.checksums.toJSON().sha512).toBe(hex);
  });

  it("httpEtag는 etag를 따옴표로 감싼 값이다", async () => {
    const key = uniqueKey();
    const object = await env.BLOBS.put(key, encode("body"));
    expect(object?.httpEtag).toBe(`"${object?.etag}"`);
  });
});

describe("R2BindingBlobStore", () => {
  const store = () => new R2BindingBlobStore(env.BLOBS);

  it("무결성 값을 R2 customMetadata에 기록한다", async () => {
    const key = uniqueKey();
    const { bytes, attrs } = await sample("metadata");
    await store().putIfAbsent(key, bytes, attrs);
    expect((await env.BLOBS.head(key))?.customMetadata).toEqual({ integrity: attrs.integrity });
  });

  it("contentType을 httpMetadata에 기록한다", async () => {
    const key = uniqueKey();
    const { bytes, attrs } = await sample("typed", "application/gzip");
    await store().putIfAbsent(key, bytes, attrs);
    expect((await env.BLOBS.head(key))?.httpMetadata?.contentType).toBe("application/gzip");
  });

  it("etag는 HTTP 헤더에 그대로 쓸 수 있는 따옴표 형식이다", async () => {
    const key = uniqueKey();
    const { bytes, attrs } = await sample("etag");
    const result = await store().putIfAbsent(key, bytes, attrs);
    expect(result.head.etag).toMatch(/^".+"$/);
    expect((await store().head(key))?.etag).toBe(result.head.etag);
  });

  it("잘못된 입력은 키가 이미 있을 때도 기존 객체를 건드리지 않고 BlobIntegrityError를 던진다", async () => {
    const key = uniqueKey();
    const first = await sample("first");
    await store().putIfAbsent(key, first.bytes, first.attrs);
    const other = await sample("second");
    await expect(
      store().putIfAbsent(key, other.bytes, { ...other.attrs, integrity: first.attrs.integrity }),
    ).rejects.toMatchObject({ name: "BlobIntegrityError" });
    expect((await store().head(key))?.integrity).toBe(first.attrs.integrity);
  });

  it("객체 크기를 넘는 범위는 끝까지로 줄어든다", async () => {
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

  it("offset이 크기 이상이면 길이 0의 빈 본문을 돌려준다", async () => {
    const key = uniqueKey();
    const { bytes, attrs } = await sample("0123456789");
    await store().putIfAbsent(key, bytes, attrs);
    for (const offset of [10, 50]) {
      const blob = await store().get(key, { offset });
      expect(blob?.range).toEqual({ offset: 10, length: 0 });
      expect(await readText((blob as NonNullable<typeof blob>).body)).toBe("");
    }
  });

  it("없는 키의 범위 get은 null", async () => {
    expect(await store().get(uniqueKey(), { offset: 0, length: 4 })).toBeNull();
  });

  it("범위 없는 get은 range 필드를 넣지 않는다", async () => {
    const key = uniqueKey();
    const { bytes, attrs } = await sample("whole");
    await store().putIfAbsent(key, bytes, attrs);
    const blob = await store().get(key);
    expect(blob).not.toBeNull();
    expect(blob).not.toHaveProperty("range");
  });

  it("길이 0 범위는 빈 본문과 길이 0의 range를 돌려준다", async () => {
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

  it("0바이트 객체도 저장하고 읽는다", async () => {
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

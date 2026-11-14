import { describe, expect, it } from "vitest";
import { R2BindingBlobStore } from "../src/r2-blob-store.ts";

async function sample(text: string) {
  const bytes = new TextEncoder().encode(text);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-512", bytes));
  let binary = "";
  for (const byte of digest) {
    binary += String.fromCharCode(byte);
  }
  return { bytes, attrs: { integrity: `sha512-${btoa(binary)}`, sizeBytes: bytes.byteLength } };
}

/** 조건부 put이 항상 실패하고(키가 있다고 응답) head는 null인, 삭제와 경쟁하는 R2 */
function racingBucket() {
  const calls = { put: 0, head: 0 };
  const bucket = {
    async put() {
      calls.put++;
      return null;
    },
    async head() {
      calls.head++;
      return null;
    },
  } as unknown as R2Bucket;
  return { bucket, calls };
}

describe("R2BindingBlobStore 삭제 경쟁", () => {
  it("조건부 put이 실패했는데 head가 null이면 put을 다시 시도하고, 횟수를 제한한다", async () => {
    const { bucket, calls } = racingBucket();
    const { bytes, attrs } = await sample("race");
    await expect(new R2BindingBlobStore(bucket).putIfAbsent("k", bytes, attrs)).rejects.toThrow(/deleted concurrently/);
    expect(calls).toEqual({ put: 3, head: 3 });
  });

  it("재시도에서 put이 성공하면 created를 돌려준다", async () => {
    const { bytes, attrs } = await sample("retry");
    let puts = 0;
    const stored = {
      key: "k",
      size: bytes.byteLength,
      httpEtag: '"e"',
      customMetadata: { integrity: attrs.integrity },
      uploaded: new Date(0),
    };
    const bucket = {
      async put() {
        return ++puts === 1 ? null : stored;
      },
      async head() {
        return null;
      },
    } as unknown as R2Bucket;
    const result = await new R2BindingBlobStore(bucket).putIfAbsent("k", bytes, attrs);
    expect(result.status).toBe("created");
    expect(puts).toBe(2);
  });
});

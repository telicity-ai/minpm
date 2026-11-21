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

/** R2 that always fails a conditional put (reports the key exists) and returns a null head: a delete race */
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

describe("R2BindingBlobStore delete race", () => {
  it("retries put when a conditional put fails and head is null, and caps the attempts", async () => {
    const { bucket, calls } = racingBucket();
    const { bytes, attrs } = await sample("race");
    await expect(new R2BindingBlobStore(bucket).putIfAbsent("k", bytes, attrs)).rejects.toThrow(/deleted concurrently/);
    expect(calls).toEqual({ put: 3, head: 3 });
  });

  it("returns created when put succeeds on a retry", async () => {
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

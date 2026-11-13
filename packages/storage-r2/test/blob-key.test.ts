import { describe, expect, it } from "vitest";
import { blobKeyForSha512 } from "../src/blob-key.ts";

describe("blobKeyForSha512", () => {
  it("content hash로 불변 객체 키를 만든다", () => {
    const hex = "ab".repeat(64);
    expect(blobKeyForSha512(hex)).toBe(`blobs/sha512/${hex}.tgz`);
  });

  it.each([
    ["너무 짧은 값", "ab"],
    ["대문자 hex", "AB".repeat(64)],
    ["경로 조작 문자", `${"a".repeat(126)}/.`],
  ])("%s은 거부한다", (_label, input) => {
    expect(() => blobKeyForSha512(input)).toThrow(TypeError);
  });
});

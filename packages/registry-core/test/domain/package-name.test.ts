import { describe, expect, it } from "vitest";
import { parsePackageName } from "../../src/domain/package-name.ts";

describe("parsePackageName", () => {
  it("scoped 이름을 scope와 이름으로 나눈다", () => {
    expect(parsePackageName("@acme/ui-kit", "publish")).toEqual({
      ok: true,
      value: { name: "@acme/ui-kit", scope: "@acme", unscopedName: "ui-kit" },
    });
  });

  it("unscoped 이름", () => {
    expect(parsePackageName("left-pad", "publish")).toEqual({
      ok: true,
      value: { name: "left-pad", scope: null, unscopedName: "left-pad" },
    });
  });

  it.each([
    ["JSONStream", /capital letters/],
    ["fs", /core module/],
    ["@acme/ui!", /special characters/],
    ["a".repeat(215), /214 characters/],
  ])("%s: 조회는 허용하지만 새로 게시할 수는 없다", (name, reason) => {
    expect(parsePackageName(name, "read").ok).toBe(true);
    const result = parsePackageName(name, "publish");
    expect(result.ok).toBe(false);
    expect(!result.ok && result.errors.join("\n")).toMatch(reason);
  });

  it.each([
    "",
    ".hidden",
    "_private",
    "-dash",
    " spaced",
    "node_modules",
    "favicon.ico",
    "@acme",
    "@acme/",
    "@acme/.dot",
    "@acme/ui/extra",
    "foo/bar",
    "foo%2fbar",
    "한글",
  ])("%j는 어떤 용도로도 유효하지 않다", (name) => {
    expect(parsePackageName(name, "read").ok).toBe(false);
    expect(parsePackageName(name, "publish").ok).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { parsePackageName } from "../../src/domain/package-name.ts";

describe("parsePackageName", () => {
  it("splits a scoped name into scope and name", () => {
    expect(parsePackageName("@acme/ui-kit", "publish")).toEqual({
      ok: true,
      value: { name: "@acme/ui-kit", scope: "@acme", unscopedName: "ui-kit" },
    });
  });

  it("unscoped name", () => {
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
  ])("%s: lookup is allowed but a new publish is not", (name, reason) => {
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
    "bad name",
  ])("%j is not valid for any purpose", (name) => {
    expect(parsePackageName(name, "read").ok).toBe(false);
    expect(parsePackageName(name, "publish").ok).toBe(false);
  });
});

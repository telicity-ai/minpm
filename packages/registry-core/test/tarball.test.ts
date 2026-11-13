import { describe, expect, it } from "vitest";
import type { PackageName } from "../src/package-name.ts";
import { tarballUrl, versionFromTarballFilename } from "../src/tarball.ts";

const scoped: PackageName = { name: "@acme/ui", scope: "@acme", unscopedName: "ui" };
const unscoped: PackageName = { name: "left-pad", scope: null, unscopedName: "left-pad" };

describe("tarballUrl", () => {
  it.each([
    ["https://npm.example.com/", scoped, "https://npm.example.com/@acme/ui/-/ui-1.0.0.tgz"],
    ["https://example.com/npm/", scoped, "https://example.com/npm/@acme/ui/-/ui-1.0.0.tgz"],
    ["https://example.com/npm", scoped, "https://example.com/npm/@acme/ui/-/ui-1.0.0.tgz"],
    ["https://npm.example.com/", unscoped, "https://npm.example.com/left-pad/-/left-pad-1.0.0.tgz"],
  ])("%s + %o", (base, pkg, expected) => {
    expect(tarballUrl(new URL(base), pkg, "1.0.0")).toBe(expected);
  });
});

describe("versionFromTarballFilename", () => {
  it.each([
    ["ui-1.0.0.tgz", "1.0.0"],
    ["ui-1.0.0-beta.1.tgz", "1.0.0-beta.1"],
    ["ui-2.0.0+build.5.tgz", "2.0.0+build.5"],
  ])("%s → %s", (filename, version) => {
    expect(versionFromTarballFilename(scoped, filename)).toBe(version);
  });

  it.each(["other-1.0.0.tgz", "ui-.tgz", "ui-1.0.0.tar.gz", "ui.tgz"])(
    "%s는 이 패키지의 tarball이 아니다",
    (filename) => {
      expect(versionFromTarballFilename(scoped, filename)).toBeNull();
    },
  );
});

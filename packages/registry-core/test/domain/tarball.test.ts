import { describe, expect, it } from "vitest";
import { tarballUrl, versionFromTarballFilename } from "../../src/domain/tarball.ts";
import { pkgName } from "../support.ts";

const scoped = pkgName("@acme/ui");
const unscoped = pkgName("left-pad");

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
    "%s is not this package's tarball",
    (filename) => {
      expect(versionFromTarballFilename(scoped, filename)).toBeNull();
    },
  );
});

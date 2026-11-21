import { describe, expect, it } from "vitest";
import { RESERVED_SEGMENT, splitPackagePath } from "../../src/domain/package-path.ts";
import { tarballFilename, tarballPath, versionFromTarballFilename } from "../../src/domain/tarball.ts";
import { pkgName } from "../support.ts";

describe("splitPackagePath", () => {
  it.each([
    [["@acme/ui"], "@acme/ui", []], // @scope%2fname decoded as one segment
    [["@acme", "ui"], "@acme/ui", []],
    [["@acme", "ui", "1.0.0"], "@acme/ui", ["1.0.0"]],
    [["left-pad"], "left-pad", []],
    [["left-pad", "-", "left-pad-1.0.0.tgz"], "left-pad", ["-", "left-pad-1.0.0.tgz"]],
  ])("%j → %s", (segments, rawName, rest) => {
    expect(splitPackagePath(segments)).toEqual({ rawName, rest });
  });

  it.each([[[]], [["@acme"]]])("null when the name slot is empty: %j", (segments) => {
    expect(splitPackagePath(segments)).toBeNull();
  });

  it("does not validate the name (validation belongs to parsePackageName)", () => {
    expect(splitPackagePath(["Not Valid!"])).toEqual({ rawName: "Not Valid!", rest: [] });
  });
});

/**
 * The writer (tarballPath) and the readers (splitPackagePath, versionFromTarballFilename) must be inverses of each other.
 * If only one side changes, the router can no longer read the URL that the packument's dist.tarball points at.
 */
describe("tarball path round trip", () => {
  it.each([
    ["@acme/ui", "1.0.0"],
    ["@acme/ui-kit", "2.0.0-beta.1+build.5"],
    ["left-pad", "1.3.0"],
  ])("%s@%s", (raw, version) => {
    const pkg = pkgName(raw);
    const split = splitPackagePath(tarballPath(pkg, version).split("/"));

    expect(split?.rawName).toBe(pkg.name);
    expect(split?.rest).toEqual([RESERVED_SEGMENT, tarballFilename(pkg, version)]);
    expect(versionFromTarballFilename(pkg, split?.rest[1] ?? "")).toBe(version);
  });

  it("a scoped tarball path is the npm-standard shape", () => {
    expect(tarballPath(pkgName("@acme/ui"), "1.0.0")).toBe("@acme/ui/-/ui-1.0.0.tgz");
    expect(tarballPath(pkgName("left-pad"), "1.0.0")).toBe("left-pad/-/left-pad-1.0.0.tgz");
  });
});

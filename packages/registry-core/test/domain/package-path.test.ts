import { describe, expect, it } from "vitest";
import { RESERVED_SEGMENT, splitPackagePath } from "../../src/domain/package-path.ts";
import { tarballFilename, tarballPath, versionFromTarballFilename } from "../../src/domain/tarball.ts";
import { pkgName } from "../support.ts";

describe("splitPackagePath", () => {
  it.each([
    [["@acme/ui"], "@acme/ui", []], // @scope%2fname이 한 세그먼트로 디코딩된 형태
    [["@acme", "ui"], "@acme/ui", []],
    [["@acme", "ui", "1.0.0"], "@acme/ui", ["1.0.0"]],
    [["left-pad"], "left-pad", []],
    [["left-pad", "-", "left-pad-1.0.0.tgz"], "left-pad", ["-", "left-pad-1.0.0.tgz"]],
  ])("%j → %s", (segments, rawName, rest) => {
    expect(splitPackagePath(segments)).toEqual({ rawName, rest });
  });

  it.each([[[]], [["@acme"]]])("이름 자리가 비면 null: %j", (segments) => {
    expect(splitPackagePath(segments)).toBeNull();
  });

  it("이름은 검증하지 않는다 (검증은 parsePackageName의 몫)", () => {
    expect(splitPackagePath(["Not Valid!"])).toEqual({ rawName: "Not Valid!", rest: [] });
  });
});

/**
 * 경로를 만드는 쪽(tarballPath)과 읽는 쪽(splitPackagePath, versionFromTarballFilename)이 서로의 역함수여야 한다.
 * 한쪽만 바뀌어 어긋나면 packument의 dist.tarball이 가리키는 URL을 라우터가 못 읽게 된다.
 */
describe("tarball 경로 왕복", () => {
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

  it("scoped tarball 경로는 npm 표준 형태다", () => {
    expect(tarballPath(pkgName("@acme/ui"), "1.0.0")).toBe("@acme/ui/-/ui-1.0.0.tgz");
    expect(tarballPath(pkgName("left-pad"), "1.0.0")).toBe("left-pad/-/left-pad-1.0.0.tgz");
  });
});

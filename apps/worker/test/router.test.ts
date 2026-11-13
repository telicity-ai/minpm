import { type PackageName, parsePackageName } from "@minpm/registry-core";
import { describe, expect, it } from "vitest";
import { matchRoute } from "../src/router.ts";

function name(raw: string): PackageName {
  const parsed = parsePackageName(raw, "read");
  if (!parsed.ok) {
    throw new Error(`invalid test fixture name: ${raw}`);
  }
  return parsed.value;
}

const acmeUi = name("@acme/ui");

describe("matchRoute", () => {
  it.each(["@acme%2fui", "@acme%2Fui", "@acme/ui"])("packument 경로 /%s", (path) => {
    expect(matchRoute("GET", `/${path}`)).toEqual({ kind: "route", route: { name: "packument", pkg: acmeUi } });
  });

  it("unscoped packument", () => {
    expect(matchRoute("GET", "/left-pad")).toEqual({
      kind: "route",
      route: { name: "packument", pkg: { name: "left-pad", scope: null, unscopedName: "left-pad" } },
    });
  });

  it("같은 경로의 PUT은 publish", () => {
    expect(matchRoute("PUT", "/@acme%2fui")).toEqual({ kind: "route", route: { name: "publish", pkg: acmeUi } });
  });

  it("버전 메타데이터", () => {
    expect(matchRoute("GET", "/@acme%2fui/1.0.0")).toEqual({
      kind: "route",
      route: { name: "version", pkg: acmeUi, version: "1.0.0" },
    });
  });

  it.each([
    "/@acme/ui/-/ui-1.0.0.tgz", // npm 표준 형태 (registry.npmjs.org와 같음)
    "/@acme%2fui/-/ui-1.0.0.tgz",
  ])("tarball 경로 %s는 GET과 HEAD를 받는다", (path) => {
    const route = { name: "tarball", pkg: acmeUi, filename: "ui-1.0.0.tgz" };
    expect(matchRoute("GET", path)).toEqual({ kind: "route", route });
    expect(matchRoute("HEAD", path)).toEqual({ kind: "route", route });
  });

  it("dist-tag 목록·설정·삭제", () => {
    expect(matchRoute("GET", "/-/package/@acme%2fui/dist-tags")).toEqual({
      kind: "route",
      route: { name: "distTags.list", pkg: acmeUi },
    });
    expect(matchRoute("PUT", "/-/package/@acme%2fui/dist-tags/beta")).toEqual({
      kind: "route",
      route: { name: "distTags.set", pkg: acmeUi, tag: "beta" },
    });
    expect(matchRoute("DELETE", "/-/package/@acme/ui/dist-tags/beta")).toEqual({
      kind: "route",
      route: { name: "distTags.remove", pkg: acmeUi, tag: "beta" },
    });
  });

  describe("npm 이름 규칙", () => {
    it("예전 규칙으로 허용되던 이름은 조회할 수 있지만 게시할 수 없다", () => {
      expect(matchRoute("GET", "/JSONStream")).toMatchObject({ kind: "route" });
      expect(matchRoute("PUT", "/JSONStream")).toMatchObject({
        kind: "bad-request",
        reason: expect.stringMatching(/capital letters/),
      });
    });

    it.each(["/.hidden", "/_private", "/@acme%2f.dot", "/foo%20bar", "/@acme%2fui%2fextra"])("%s는 400", (path) => {
      expect(matchRoute("GET", path)).toMatchObject({ kind: "bad-request" });
    });
  });

  it("세그먼트를 한 번만 디코딩하므로 %252f는 슬래시가 되지 않는다", () => {
    // `foo%2fbar`(리터럴 %)로 디코딩되어 이름 규칙에서 거부된다.
    expect(matchRoute("GET", "/foo%252fbar")).toMatchObject({ kind: "bad-request" });
    // `@acme%2fui`는 scope 세그먼트로만 해석되어 `@acme/ui`가 되지 않는다.
    expect(matchRoute("GET", "/@acme%252fui")).toEqual({ kind: "not-found" });
  });

  it("잘못된 percent-encoding은 400", () => {
    expect(matchRoute("GET", "/%E0%A4%A")).toMatchObject({ kind: "bad-request" });
  });

  it.each(["/", "//left-pad", "/left-pad/", "/@acme", "/-/unknown", "/left-pad/-"])("%s는 404", (path) => {
    expect(matchRoute("GET", path)).toEqual({ kind: "not-found" });
  });

  it("허용되지 않은 메서드는 이름 검증 전에 405", () => {
    expect(matchRoute("POST", "/.hidden")).toEqual({ kind: "method-not-allowed", allow: ["GET", "PUT"] });
  });

  it("프로토타입 속성 이름의 메서드는 라우트로 취급하지 않는다", () => {
    expect(matchRoute("__proto__", "/-/ping")).toEqual({ kind: "method-not-allowed", allow: ["GET"] });
  });
});

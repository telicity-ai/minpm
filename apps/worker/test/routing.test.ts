import { type PackageName, parsePackageName } from "@minpm/registry-core";
import { describe, expect, it } from "vitest";
import { probe, send } from "./support/probe.ts";

function name(raw: string): PackageName {
  const parsed = parsePackageName(raw, "read");
  if (!parsed.ok) {
    throw new Error(`invalid test fixture name: ${raw}`);
  }
  return parsed.value;
}

const acmeUi = name("@acme/ui");

describe("routing", () => {
  it.each(["@acme%2fui", "@acme%2Fui", "@acme/ui"])("packument 경로 /%s", async (path) => {
    expect(await probe("GET", `/${path}`)).toEqual({ kind: "route", route: { name: "packument", pkg: acmeUi } });
  });

  it("unscoped packument", async () => {
    expect(await probe("GET", "/left-pad")).toEqual({
      kind: "route",
      route: { name: "packument", pkg: { name: "left-pad", scope: null, unscopedName: "left-pad" } },
    });
  });

  it("같은 경로의 PUT은 publish", async () => {
    expect(await probe("PUT", "/@acme%2fui")).toEqual({ kind: "route", route: { name: "publish", pkg: acmeUi } });
  });

  it("버전 메타데이터", async () => {
    expect(await probe("GET", "/@acme%2fui/1.0.0")).toEqual({
      kind: "route",
      route: { name: "version", pkg: acmeUi, version: "1.0.0" },
    });
  });

  it("버전의 인코딩된 문자는 한 번만 디코딩한다", async () => {
    expect(await probe("GET", "/@acme%2fui/2.0.0%2Bbuild.5")).toMatchObject({
      route: { name: "version", version: "2.0.0+build.5" },
    });
  });

  it.each([
    "/@acme/ui/-/ui-1.0.0.tgz", // npm 표준 형태 (registry.npmjs.org와 같음)
    "/@acme%2fui/-/ui-1.0.0.tgz",
  ])("tarball 경로 %s는 GET과 HEAD를 받는다", async (path) => {
    const route = { name: "tarball", pkg: acmeUi, filename: "ui-1.0.0.tgz" };
    expect(await probe("GET", path)).toEqual({ kind: "route", route });
    expect((await send("HEAD", path)).status).toBe(200);
  });

  it("dist-tag 목록·설정·삭제", async () => {
    expect(await probe("GET", "/-/package/@acme%2fui/dist-tags")).toEqual({
      kind: "route",
      route: { name: "distTags.list", pkg: acmeUi },
    });
    expect(await probe("PUT", "/-/package/@acme%2fui/dist-tags/beta")).toEqual({
      kind: "route",
      route: { name: "distTags.set", pkg: acmeUi, tag: "beta" },
    });
    expect(await probe("DELETE", "/-/package/@acme/ui/dist-tags/beta")).toEqual({
      kind: "route",
      route: { name: "distTags.remove", pkg: acmeUi, tag: "beta" },
    });
  });

  describe("npm 이름 규칙", () => {
    it("예전 규칙으로 허용되던 이름은 조회할 수 있지만 게시할 수 없다", async () => {
      expect(await probe("GET", "/JSONStream")).toMatchObject({ kind: "route" });
      expect(await probe("PUT", "/JSONStream")).toMatchObject({
        kind: "bad-request",
        reason: expect.stringMatching(/capital letters/),
      });
    });

    it.each(["/.hidden", "/_private", "/@acme%2f.dot", "/foo%20bar", "/@acme%2fui%2fextra", "/-foo"])(
      "%s는 400",
      async (path) => {
        expect(await probe("GET", path)).toMatchObject({ kind: "bad-request" });
      },
    );
  });

  it("세그먼트를 한 번만 디코딩하므로 %252f는 슬래시가 되지 않는다", async () => {
    // `foo%2fbar`(리터럴 %)로 디코딩되어 이름 규칙에서 거부된다.
    expect(await probe("GET", "/foo%252fbar")).toMatchObject({ kind: "bad-request" });
    // `@acme%2fui`는 scope 세그먼트로만 해석되어 `@acme/ui`가 되지 않는다.
    expect(await probe("GET", "/@acme%252fui")).toEqual({ kind: "not-found" });
  });

  it("인코딩된 예약 세그먼트(%2d)도 `-`로 취급한다", async () => {
    expect(await probe("GET", "/left-pad/%2d")).toEqual({ kind: "not-found" });
    expect(await probe("GET", "/left-pad/%2d/left-pad-1.0.0.tgz")).toMatchObject({ route: { name: "tarball" } });
  });

  it("잘못된 percent-encoding은 400", async () => {
    expect(await probe("GET", "/%E0%A4%A")).toMatchObject({ kind: "bad-request" });
    expect(await probe("GET", "/left-pad/%zz")).toMatchObject({ kind: "bad-request" });
  });

  it.each(["/", "//left-pad", "/left-pad/", "/@acme", "/-/unknown", "/left-pad/-", "/-", "/-/package"])(
    "%s는 404",
    async (path) => {
      expect(await probe("GET", path)).toEqual({ kind: "not-found" });
    },
  );

  it("허용되지 않은 메서드는 이름 검증 전에 405", async () => {
    expect(await probe("POST", "/.hidden")).toEqual({ kind: "method-not-allowed", allow: ["GET", "PUT"] });
  });

  it("HEAD는 선언한 라우트(tarball)에만 허용한다", async () => {
    expect(await probe("HEAD", "/left-pad")).toEqual({ kind: "method-not-allowed", allow: ["GET", "PUT"] });
    expect(await probe("HEAD", "/-/ping")).toEqual({ kind: "method-not-allowed", allow: ["GET"] });
    expect(await probe("POST", "/left-pad/-/left-pad-1.0.0.tgz")).toEqual({
      kind: "method-not-allowed",
      allow: ["GET", "HEAD"],
    });
  });

  // 직접 만든 라우터는 `__proto__` 같은 메서드 이름이 라우트 객체의 프로토타입 속성을 집어 오지 않게 막아야 했다.
  // workerd는 표준 HTTP 메서드가 아니면 Request 생성에서 거부하므로 이제 그런 메서드는 라우터에 도달하지 않는다.
  it.each(["OPTIONS", "PATCH"])("선언하지 않은 표준 메서드 %s는 405", async (method) => {
    expect(await probe(method, "/-/ping")).toEqual({ kind: "method-not-allowed", allow: ["GET"] });
    expect(await probe(method, "/left-pad")).toEqual({ kind: "method-not-allowed", allow: ["GET", "PUT"] });
  });
});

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
  it.each(["@acme%2fui", "@acme%2Fui", "@acme/ui"])("packument path /%s", async (path) => {
    expect(await probe("GET", `/${path}`)).toEqual({ kind: "route", route: { name: "packument", pkg: acmeUi } });
  });

  it("unscoped packument", async () => {
    expect(await probe("GET", "/left-pad")).toEqual({
      kind: "route",
      route: { name: "packument", pkg: { name: "left-pad", scope: null, unscopedName: "left-pad" } },
    });
  });

  it("PUT on the same path is publish", async () => {
    expect(await probe("PUT", "/@acme%2fui")).toEqual({ kind: "route", route: { name: "publish", pkg: acmeUi } });
  });

  it("version metadata", async () => {
    expect(await probe("GET", "/@acme%2fui/1.0.0")).toEqual({
      kind: "route",
      route: { name: "version", pkg: acmeUi, version: "1.0.0" },
    });
  });

  it("decodes encoded characters in the version only once", async () => {
    expect(await probe("GET", "/@acme%2fui/2.0.0%2Bbuild.5")).toMatchObject({
      route: { name: "version", version: "2.0.0+build.5" },
    });
  });

  it.each([
    "/@acme/ui/-/ui-1.0.0.tgz", // npm's standard form (same as registry.npmjs.org)
    "/@acme%2fui/-/ui-1.0.0.tgz",
  ])("tarball path %s accepts GET and HEAD", async (path) => {
    const route = { name: "tarball", pkg: acmeUi, filename: "ui-1.0.0.tgz" };
    expect(await probe("GET", path)).toEqual({ kind: "route", route });
    expect((await send("HEAD", path)).status).toBe(200);
  });

  it("dist-tag list, set, and delete", async () => {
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

  describe("npm name rules", () => {
    it("a name allowed by the old rules can be read but not published", async () => {
      expect(await probe("GET", "/JSONStream")).toMatchObject({ kind: "route" });
      expect(await probe("PUT", "/JSONStream")).toMatchObject({
        kind: "bad-request",
        reason: expect.stringMatching(/capital letters/),
      });
    });

    it.each(["/.hidden", "/_private", "/@acme%2f.dot", "/foo%20bar", "/@acme%2fui%2fextra", "/-foo"])(
      "%s is 400",
      async (path) => {
        expect(await probe("GET", path)).toMatchObject({ kind: "bad-request" });
      },
    );
  });

  it("decodes each segment only once, so %252f does not become a slash", async () => {
    // Decodes to `foo%2fbar` (a literal %) and is rejected by the name rules.
    expect(await probe("GET", "/foo%252fbar")).toMatchObject({ kind: "bad-request" });
    // `@acme%2fui` is read only as a scope segment and does not become `@acme/ui`.
    expect(await probe("GET", "/@acme%252fui")).toEqual({ kind: "not-found" });
  });

  it("an encoded reserved segment (%2d) is also treated as `-`", async () => {
    expect(await probe("GET", "/left-pad/%2d")).toEqual({ kind: "not-found" });
    expect(await probe("GET", "/left-pad/%2d/left-pad-1.0.0.tgz")).toMatchObject({ route: { name: "tarball" } });
  });

  it("bad percent-encoding is 400", async () => {
    expect(await probe("GET", "/%E0%A4%A")).toMatchObject({ kind: "bad-request" });
    expect(await probe("GET", "/left-pad/%zz")).toMatchObject({ kind: "bad-request" });
  });

  it.each(["/", "//left-pad", "/left-pad/", "/@acme", "/-/unknown", "/left-pad/-", "/-", "/-/package"])(
    "%s is 404",
    async (path) => {
      expect(await probe("GET", path)).toEqual({ kind: "not-found" });
    },
  );

  it("a disallowed method is 405 before name validation", async () => {
    expect(await probe("POST", "/.hidden")).toEqual({ kind: "method-not-allowed", allow: ["GET", "PUT"] });
  });

  it("HEAD is allowed only on routes that declare it (tarball)", async () => {
    expect(await probe("HEAD", "/left-pad")).toEqual({ kind: "method-not-allowed", allow: ["GET", "PUT"] });
    expect(await probe("HEAD", "/-/ping")).toEqual({ kind: "method-not-allowed", allow: ["GET"] });
    expect(await probe("POST", "/left-pad/-/left-pad-1.0.0.tgz")).toEqual({
      kind: "method-not-allowed",
      allow: ["GET", "HEAD"],
    });
  });

  // The hand-rolled router had to stop method names such as `__proto__` from picking up prototype properties of the route object.
  // workerd rejects a Request whose method is not a standard HTTP method, so those methods no longer reach the router.
  it.each(["OPTIONS", "PATCH"])("an undeclared standard method %s is 405", async (method) => {
    expect(await probe(method, "/-/ping")).toEqual({ kind: "method-not-allowed", allow: ["GET"] });
    expect(await probe(method, "/left-pad")).toEqual({ kind: "method-not-allowed", allow: ["GET", "PUT"] });
  });
});

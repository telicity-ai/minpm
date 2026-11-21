import { describe, expect, it } from "vitest";
import { checkAccess, type Principal } from "../../src/domain/policy.ts";
import { pkgName } from "../support.ts";

const principal = (
  permission: Principal["scopes"]["permission"],
  scopes?: string[],
  packages: string[] = [],
): Principal => ({
  tokenId: "abc",
  label: "ci",
  scopes: scopes ? { permission, grants: { scopes, packages } } : { permission },
});

describe("checkAccess", () => {
  it("forbidden when the permission level is too low", () => {
    expect(checkAccess(principal("read"), "publish", pkgName("@acme/ui"))).toBe("forbidden");
    expect(checkAccess(principal("publish"), "publish", pkgName("@acme/ui"))).toBe("ok");
    expect(checkAccess(principal("admin"), "read", null)).toBe("ok");
  });

  it("a package outside the scope limit is forbidden; a route that does not deal with a package checks only the permission level", () => {
    expect(checkAccess(principal("publish", ["@acme"]), "read", pkgName("@other/ui"))).toBe("forbidden");
    expect(checkAccess(principal("publish", ["@acme"]), "read", pkgName("lodash"))).toBe("forbidden");
    expect(checkAccess(principal("publish", ["@acme"]), "read", pkgName("@acme/ui"))).toBe("ok");
    expect(checkAccess(principal("read", ["@acme"]), "read", null)).toBe("ok");
  });

  it("a per-package grant allows only that one package (ADR-07 §5)", () => {
    const oidc = principal("publish", [], ["@acme/ui"]);
    expect(checkAccess(oidc, "publish", pkgName("@acme/ui"))).toBe("ok");
    expect(checkAccess(oidc, "publish", pkgName("@acme/other"))).toBe("forbidden");
    expect(checkAccess(oidc, "admin", pkgName("@acme/ui"))).toBe("forbidden");
  });
});

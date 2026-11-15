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
  it("권한 수준이 모자라면 forbidden", () => {
    expect(checkAccess(principal("read"), "publish", pkgName("@acme/ui"))).toBe("forbidden");
    expect(checkAccess(principal("publish"), "publish", pkgName("@acme/ui"))).toBe("ok");
    expect(checkAccess(principal("admin"), "read", null)).toBe("ok");
  });

  it("scope 제한 밖의 패키지는 forbidden, 패키지를 다루지 않는 라우트는 권한 수준만 본다", () => {
    expect(checkAccess(principal("publish", ["@acme"]), "read", pkgName("@other/ui"))).toBe("forbidden");
    expect(checkAccess(principal("publish", ["@acme"]), "read", pkgName("lodash"))).toBe("forbidden");
    expect(checkAccess(principal("publish", ["@acme"]), "read", pkgName("@acme/ui"))).toBe("ok");
    expect(checkAccess(principal("read", ["@acme"]), "read", null)).toBe("ok");
  });

  it("패키지 단위 grant는 그 패키지 하나만 허용한다 (ADR-07 §5)", () => {
    const oidc = principal("publish", [], ["@acme/ui"]);
    expect(checkAccess(oidc, "publish", pkgName("@acme/ui"))).toBe("ok");
    expect(checkAccess(oidc, "publish", pkgName("@acme/other"))).toBe("forbidden");
    expect(checkAccess(oidc, "admin", pkgName("@acme/ui"))).toBe("forbidden");
  });
});

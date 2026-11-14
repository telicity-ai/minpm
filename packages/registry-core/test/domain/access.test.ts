import { describe, expect, it } from "vitest";
import { checkAccess, type Principal } from "../../src/domain/policy.ts";
import { pkgName } from "../support.ts";

const principal = (permission: Principal["scopes"]["permission"], packageScopes?: string[]): Principal => ({
  tokenId: "abc",
  label: "ci",
  scopes: packageScopes ? { permission, packageScopes } : { permission },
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
});

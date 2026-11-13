import { describe, expect, it } from "vitest";
import { hasPermission, isInScope } from "../../src/domain/policy.ts";
import { pkgName } from "../support.ts";

describe("hasPermission", () => {
  it.each([
    ["read", "read", true],
    ["publish", "read", true],
    ["admin", "publish", true],
    ["read", "publish", false],
    ["publish", "admin", false],
  ] as const)("%s 토큰으로 %s 요구: %s", (granted, required, expected) => {
    expect(hasPermission(granted, required)).toBe(expected);
  });
});

describe("isInScope", () => {
  it("scope 제한이 없으면 모든 패키지를 허용한다", () => {
    expect(isInScope(pkgName("@acme/ui"), undefined)).toBe(true);
    expect(isInScope(pkgName("left-pad"), undefined)).toBe(true);
  });

  it("지정한 scope의 패키지만 허용한다", () => {
    expect(isInScope(pkgName("@acme/ui"), ["@acme"])).toBe(true);
    expect(isInScope(pkgName("@other/ui"), ["@acme"])).toBe(false);
  });

  it("scope 이름이 접두사만 같은 경우는 허용하지 않는다", () => {
    expect(isInScope(pkgName("@acme-evil/ui"), ["@acme"])).toBe(false);
  });

  it("unscoped 패키지는 scope 제한이 있으면 거부한다", () => {
    expect(isInScope(pkgName("left-pad"), ["@acme"])).toBe(false);
  });

  it("빈 allowlist는 아무것도 허용하지 않는다", () => {
    expect(isInScope(pkgName("@acme/ui"), [])).toBe(false);
  });
});

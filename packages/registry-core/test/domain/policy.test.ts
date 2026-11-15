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

  const scopes = (...list: string[]) => ({ scopes: list, packages: [] });
  const packages = (...list: string[]) => ({ scopes: [], packages: list });

  it("지정한 scope의 패키지만 허용한다", () => {
    expect(isInScope(pkgName("@acme/ui"), scopes("@acme"))).toBe(true);
    expect(isInScope(pkgName("@other/ui"), scopes("@acme"))).toBe(false);
  });

  it("scope 이름이 접두사만 같은 경우는 허용하지 않는다", () => {
    expect(isInScope(pkgName("@acme-evil/ui"), scopes("@acme"))).toBe(false);
  });

  it("unscoped 패키지는 scope 제한이 있으면 거부한다", () => {
    expect(isInScope(pkgName("left-pad"), scopes("@acme"))).toBe(false);
  });

  it("빈 allowlist는 아무것도 허용하지 않는다", () => {
    expect(isInScope(pkgName("@acme/ui"), scopes())).toBe(false);
    expect(isInScope(pkgName("left-pad"), { scopes: [], packages: [] })).toBe(false);
  });

  it("패키지 grant는 전체 이름이 같은 패키지 하나만 허용한다", () => {
    expect(isInScope(pkgName("@acme/ui"), packages("@acme/ui"))).toBe(true);
    expect(isInScope(pkgName("@acme/ui-kit"), packages("@acme/ui"))).toBe(false);
    expect(isInScope(pkgName("@acme/other"), packages("@acme/ui"))).toBe(false);
    expect(isInScope(pkgName("left-pad"), packages("left-pad"))).toBe(true);
  });

  it("scope grant와 패키지 grant는 합쳐서 판정한다", () => {
    const both = { scopes: ["@acme"], packages: ["@beta/x"] };
    expect(isInScope(pkgName("@acme/ui"), both)).toBe(true);
    expect(isInScope(pkgName("@beta/x"), both)).toBe(true);
    expect(isInScope(pkgName("@beta/y"), both)).toBe(false);
  });
});

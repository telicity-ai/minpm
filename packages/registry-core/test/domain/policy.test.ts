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
  ] as const)("%s token requiring %s: %s", (granted, required, expected) => {
    expect(hasPermission(granted, required)).toBe(expected);
  });
});

describe("isInScope", () => {
  it("with no scope limit every package is allowed", () => {
    expect(isInScope(pkgName("@acme/ui"), undefined)).toBe(true);
    expect(isInScope(pkgName("left-pad"), undefined)).toBe(true);
  });

  const scopes = (...list: string[]) => ({ scopes: list, packages: [] });
  const packages = (...list: string[]) => ({ scopes: [], packages: list });

  it("allows only packages in the given scope", () => {
    expect(isInScope(pkgName("@acme/ui"), scopes("@acme"))).toBe(true);
    expect(isInScope(pkgName("@other/ui"), scopes("@acme"))).toBe(false);
  });

  it("does not allow a scope name that only shares a prefix", () => {
    expect(isInScope(pkgName("@acme-evil/ui"), scopes("@acme"))).toBe(false);
  });

  it("an unscoped package is rejected when a scope limit is set", () => {
    expect(isInScope(pkgName("left-pad"), scopes("@acme"))).toBe(false);
  });

  it("an empty allowlist allows nothing", () => {
    expect(isInScope(pkgName("@acme/ui"), scopes())).toBe(false);
    expect(isInScope(pkgName("left-pad"), { scopes: [], packages: [] })).toBe(false);
  });

  it("a package grant allows only the one package with the same full name", () => {
    expect(isInScope(pkgName("@acme/ui"), packages("@acme/ui"))).toBe(true);
    expect(isInScope(pkgName("@acme/ui-kit"), packages("@acme/ui"))).toBe(false);
    expect(isInScope(pkgName("@acme/other"), packages("@acme/ui"))).toBe(false);
    expect(isInScope(pkgName("left-pad"), packages("left-pad"))).toBe(true);
  });

  it("a scope grant and a package grant are judged together", () => {
    const both = { scopes: ["@acme"], packages: ["@beta/x"] };
    expect(isInScope(pkgName("@acme/ui"), both)).toBe(true);
    expect(isInScope(pkgName("@beta/x"), both)).toBe(true);
    expect(isInScope(pkgName("@beta/y"), both)).toBe(false);
  });
});

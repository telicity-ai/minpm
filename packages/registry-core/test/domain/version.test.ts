import { describe, expect, it } from "vitest";
import { isValidSemVer } from "../../src/domain/version.ts";

describe("isValidSemVer", () => {
  it.each([
    "0.0.0",
    "1.0.0",
    "10.20.30",
    "1.0.0-alpha",
    "1.0.0-alpha.1",
    "1.0.0-0.3.7",
    "1.0.0-x.7.z.92",
    "1.0.0-alpha-a.b-c-somethinglong",
    "1.0.0+build.1",
    "1.0.0-beta+exp.sha.5114f85",
    "1.0.0+0.build.1-rc.10000aaa-kk-0.1",
    "1.2.3-0A.is.legal",
  ])("valid: %s", (v) => {
    expect(isValidSemVer(v)).toBe(true);
  });

  it.each([
    "",
    "1",
    "1.2",
    "1.2.3.4",
    "v1.0.0",
    "=1.0.0",
    " 1.0.0",
    "1.0.0 ",
    "1.0.0\n",
    "01.0.0",
    "1.01.0",
    "1.0.01",
    "-1.0.0",
    "1.0.0-",
    "1.0.0-01",
    "1.0.0-alpha..1",
    "1.0.0+",
    "1.0.0+build..1",
    "1.0.0-alpha_beta",
    "1.0.x",
    "latest",
  ])("invalid: %j", (v) => {
    expect(isValidSemVer(v)).toBe(false);
  });

  it("accepts at most 256 characters", () => {
    const base = "1.0.0-";
    expect(isValidSemVer(base + "a".repeat(256 - base.length))).toBe(true);
    expect(isValidSemVer(base + "a".repeat(257 - base.length))).toBe(false);
  });
});

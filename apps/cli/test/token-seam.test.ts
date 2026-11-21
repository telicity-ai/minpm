import { insertTokenSql, listTokensSql, revokeTokenSql, revokeTokensBySubjectSql } from "@minpm/metadata-d1/token-sql";
import { generateToken, resolveTokenExpiry } from "@minpm/registry-core";
import { describe, expect, it } from "vitest";

/**
 * Pins the two boundaries `minpm token ...` (F5) depends on. The operator CLI creates the token locally (`generateToken`)
 * and writes only the hash to D1 via `wrangler d1 execute` (`token-sql`). Once the implementation lands, add real command tests to this file.
 */
describe("token CLI seams", () => {
  it("can import token-sql and the token domain functions from the CLI", () => {
    for (const fn of [insertTokenSql, listTokensSql, revokeTokenSql, revokeTokensBySubjectSql]) {
      expect(typeof fn).toBe("function");
    }
    expect(typeof generateToken).toBe("function");
    expect(typeof resolveTokenExpiry).toBe("function");
  });
});

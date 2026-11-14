import { insertTokenSql, listTokensSql, revokeTokenSql, revokeTokensBySubjectSql } from "@minpm/metadata-d1/token-sql";
import { generateToken, resolveTokenExpiry } from "@minpm/registry-core";
import { describe, expect, it } from "vitest";

/**
 * `minpm token ...`(F5)가 의존하는 두 경계를 고정한다. 운영자 CLI는 토큰을 로컬에서 만들고(`generateToken`)
 * 해시만 `wrangler d1 execute`로 D1에 쓴다(`token-sql`). 구현이 채워지면 이 파일에 실제 명령 테스트를 더한다.
 */
describe("token CLI seams", () => {
  it("token-sql과 token 도메인 함수를 CLI에서 import할 수 있다", () => {
    for (const fn of [insertTokenSql, listTokensSql, revokeTokenSql, revokeTokensBySubjectSql]) {
      expect(typeof fn).toBe("function");
    }
    expect(typeof generateToken).toBe("function");
    expect(typeof resolveTokenExpiry).toBe("function");
  });
});

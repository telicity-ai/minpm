import { exchangeOidcToken } from "@minpm/registry-core";
import type { OidcContext } from "../context.ts";
import { jsonResponse, oidcExchangeError } from "../http.ts";

/**
 * `POST /-/npm/v1/oidc/token/exchange/package/{name}` — npm trusted publishing의 OIDC 교환 (ADR-07 §1).
 * 게이트(`auth: "oidc"`)가 요청 상한, 패키지 이름, JWT 서명을 검증한 뒤에만 불린다. 요청 본문은 없다.
 *
 * 응답: `{"token":"minpm_…"}`. npm CLI는 이 토큰을 그 레지스트리의 `_authToken`으로 설정한 뒤 게시한다.
 * 실패는 모두 같은 401이다. 실패 이유와 서명된 클레임은 운영자가 정책을 고칠 수 있도록 로그에만 남긴다 (ADR-07 §9).
 */
export async function oidcExchange(ctx: OidcContext): Promise<Response> {
  const { pkg, claims } = ctx;
  const result = await exchangeOidcToken(ctx.auth, { pkg, claims });
  if (!result.ok) {
    console.warn("oidc exchange rejected", {
      stage: result.reason,
      package: pkg.name,
      repository: claims.repository,
      workflowRef: claims.workflowRef,
      environment: claims.environment,
      runnerEnvironment: claims.runnerEnvironment,
    });
    return oidcExchangeError(401);
  }
  console.log("oidc token issued", {
    tokenId: result.publicId,
    package: pkg.name,
    policyId: result.policyId,
    repository: claims.repository,
    workflowRef: claims.workflowRef,
  });
  return jsonResponse({ token: result.token }, { headers: { "cache-control": "no-store", pragma: "no-cache" } });
}

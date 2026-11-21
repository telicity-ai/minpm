import { exchangeOidcToken } from "@minpm/registry-core";
import type { OidcContext } from "../context.ts";
import { jsonResponse, oidcExchangeError } from "../http.ts";

/**
 * `POST /-/npm/v1/oidc/token/exchange/package/{name}` — OIDC exchange for npm trusted publishing (ADR-07 §1).
 * Called only after the gate (`auth: "oidc"`) verifies the request limit, package name, and JWT signature. There is no request body.
 *
 * Response: `{"token":"minpm_…"}`. The npm CLI sets this token as that registry's `_authToken` and then publishes.
 * Every failure is the same 401. The failure reason and signed claims are logged only, so the operator can fix policy (ADR-07 §9).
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

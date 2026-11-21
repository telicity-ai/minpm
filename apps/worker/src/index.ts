import { handleRequest } from "./app.ts";
import { purgeExpiredOidcTokens } from "./oidc-cleanup.ts";
import { reconcileStaging } from "./reconcile.ts";

/**
 * Public entry point of the `@minpm/worker` package. A separate deploy project re-exports this default export as its Worker.
 *
 *   export { default } from "@minpm/worker";
 *
 * Binding names (`BLOBS`, `DB`, `REGISTRY_URL`, `TOKEN_PEPPER`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `AUTH_RATE_LIMIT`)
 * are the contract with the deploy project.
 * Changing them also requires updating the Env contract in `examples/deployment/wrangler.jsonc` and `docs/operations/deploy.md`.
 */
export default {
  fetch(request, env) {
    return handleRequest(request, env);
  },
  scheduled(_controller, env, ctx) {
    ctx.waitUntil(reconcileStaging(env));
    ctx.waitUntil(purgeExpiredOidcTokens(env));
  },
} satisfies ExportedHandler<Env>;

import { handleRequest } from "./app.ts";
import { purgeExpiredOidcTokens } from "./oidc-cleanup.ts";
import { reconcileStaging } from "./reconcile.ts";

/**
 * `@minpm/worker` 패키지의 공개 진입점. 별도 배포 프로젝트는 이 default export를 그대로 Worker로 내보낸다.
 *
 *   export { default } from "@minpm/worker";
 *
 * 바인딩 이름(`BLOBS`, `DB`, `REGISTRY_URL`, `TOKEN_PEPPER`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`, `AUTH_RATE_LIMIT`)은
 * 배포 프로젝트와의 계약이다.
 * 바꾸면 `examples/deployment/wrangler.jsonc`와 `docs/operations/deploy.md`의 Env 계약도 함께 고친다.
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

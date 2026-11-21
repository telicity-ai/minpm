import { OIDC_TOKEN_RETENTION_MS } from "@minpm/registry-core";
import { createAuthDeps } from "./deps.ts";

/**
 * Deletes OIDC exchange tokens, one per publish, whose retention period after expiry has passed (ADR-07 §9). Called from cron.
 * Failures are only logged, because the next cron run retries.
 */
export async function purgeExpiredOidcTokens(env: Env, now: Date = new Date()): Promise<void> {
  try {
    const removed = await createAuthDeps(env).tokens.purgeExpiredOidcTokens(
      new Date(now.getTime() - OIDC_TOKEN_RETENTION_MS),
    );
    if (removed > 0) {
      console.log("purged expired oidc tokens", { removed });
    }
  } catch (error) {
    console.error("oidc token cleanup failed", { error });
  }
}

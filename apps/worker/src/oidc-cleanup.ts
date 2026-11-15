import { OIDC_TOKEN_RETENTION_MS } from "@minpm/registry-core";
import { createAuthDeps } from "./deps.ts";

/**
 * 게시마다 하나씩 쌓이는 OIDC 교환 토큰 중 만료 후 보존 기간이 지난 행을 지운다 (ADR-07 §9). cron에서 부른다.
 * 실패해도 다음 cron에서 다시 시도하면 되므로 오류는 로그만 남긴다.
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

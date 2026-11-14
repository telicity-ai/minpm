import { notImplemented } from "../domain/errors.ts";
import type { Principal } from "../domain/policy.ts";
import type { AuthDeps } from "./deps.ts";

export type AuthResult =
  | { ok: true; principal: Principal }
  /** 헤더 없음·형식 오류·id 없음·해시 불일치·만료·회수를 구분하지 않는다 (ADR-06 §2). */
  | { ok: false };

/**
 * Bearer 토큰을 검증한다 (§6.1, INV-4). AuthStore만 읽는다.
 *
 * 1. `parseBearerToken(authorization)` — 실패하면 { ok: false }
 * 2. `deps.tokens.findTokenByPublicId(publicId)` — 없으면 { ok: false }
 * 3. `hashTokenSecret(pepper, secret)`와 `tokenHash`를 `timingSafeEqualHex`로 비교
 * 4. `expiresAt <= now` 또는 `revokedAt !== null`이면 { ok: false }
 *
 * id가 없는 경우에도 해시 계산을 건너뛰지 않아 응답 시간으로 id 존재 여부를 알 수 없게 한다.
 * 호출자(routing/define.ts)는 { ok: false }를 401로 바꾼다.
 */
export async function authenticate(_deps: AuthDeps, _authorization: string | null): Promise<AuthResult> {
  throw notImplemented("authentication");
}

/** private 메타데이터·tarball은 공유 캐시에 남기지 않는다 (§4.2, §6.1). */
const PRIVATE_NO_STORE = "private, no-store";

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json");
  if (!headers.has("cache-control")) {
    headers.set("cache-control", PRIVATE_NO_STORE);
  }
  return new Response(JSON.stringify(body), { ...init, headers });
}

/** npm 클라이언트는 `{ "error": "<message>" }` 본문을 사용자에게 보여 준다. */
export function errorResponse(status: number, message: string, headers?: HeadersInit): Response {
  return jsonResponse({ error: message }, { status, headers });
}

/**
 * CI OIDC 교환의 실패 응답 (ADR-07 §1). npm CLI는 교환 실패를 `--loglevel verbose`에서 본문의 `message`로만 보여 준다.
 * 실패 이유(서명, `aud`, 만료, 정책, 재사용)는 응답으로 구분하지 않는다.
 */
export function oidcExchangeError(status: 401 | 429 | 503 | 500, headers?: HeadersInit): Response {
  const reason = { 401: "unauthorized", 429: "too many requests", 503: "unavailable", 500: "internal error" }[status];
  const merged = new Headers(headers);
  merged.set("cache-control", "no-store");
  return jsonResponse({ error: reason, message: `OIDC token exchange error - ${reason}` }, { status, headers: merged });
}

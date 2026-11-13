/** private 메타데이터·tarball은 공유 캐시에 남기지 않는다 (§4.2, §6.1). */
export const PRIVATE_NO_STORE = "private, no-store";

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

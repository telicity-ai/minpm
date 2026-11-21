/** Private metadata and tarballs are not stored in a shared cache (§4.2, §6.1). */
const PRIVATE_NO_STORE = "private, no-store";

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json");
  if (!headers.has("cache-control")) {
    headers.set("cache-control", PRIVATE_NO_STORE);
  }
  return new Response(JSON.stringify(body), { ...init, headers });
}

/** The npm client shows the `{ "error": "<message>" }` body to the user. */
export function errorResponse(status: number, message: string, headers?: HeadersInit): Response {
  return jsonResponse({ error: message }, { status, headers });
}

/**
 * Failure response for the CI OIDC exchange (ADR-07 §1). The npm CLI shows an exchange failure only as the body's `message` at `--loglevel verbose`.
 * Failure reasons (signature, `aud`, expiry, policy, reuse) are not distinguished in the response.
 */
export function oidcExchangeError(status: 401 | 429 | 503 | 500, headers?: HeadersInit): Response {
  const reason = { 401: "unauthorized", 429: "too many requests", 503: "unavailable", 500: "internal error" }[status];
  const merged = new Headers(headers);
  merged.set("cache-control", "no-store");
  return jsonResponse({ error: reason, message: `OIDC token exchange error - ${reason}` }, { status, headers: merged });
}

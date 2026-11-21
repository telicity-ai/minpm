import { exchangeAuthCode } from "@minpm/registry-core";
import type { FlowContext } from "../context.ts";
import { jsonResponse } from "../http.ts";

/**
 * `POST /-/auth/token` — exchanges `minpm login`'s one-time code for a token (ADR-06 §3). Accepted without a token (`auth: "flow"`).
 *
 * Request: `{"grant_type":"authorization_code","code":"…","code_verifier":"…","redirect_uri":"http://127.0.0.1:<port>/"}`
 * Response: `{"token":"minpm_…","username":"<email>","permission":"read","expires":"<ISO 8601>"}`
 * Errors use the RFC 6749 §5.2 shape (`{"error":"invalid_grant"}`). Failure reasons are not distinguished.
 */

const MAX_BODY_BYTES = 4 * 1024;

export async function authToken(ctx: FlowContext): Promise<Response> {
  const type = ctx.request.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/json")) {
    return oauthError(415, "invalid_request");
  }
  const length = Number(ctx.request.headers.get("content-length") ?? "0");
  if (length > MAX_BODY_BYTES) {
    return oauthError(413, "invalid_request");
  }
  const bytes = new Uint8Array(await ctx.request.arrayBuffer());
  if (bytes.byteLength > MAX_BODY_BYTES) {
    return oauthError(413, "invalid_request");
  }

  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return oauthError(400, "invalid_request");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return oauthError(400, "invalid_request");
  }
  const fields = body as Record<string, unknown>;
  if (fields.grant_type !== "authorization_code") {
    return oauthError(400, "unsupported_grant_type");
  }

  const result = await exchangeAuthCode(ctx.auth, {
    code: fields.code,
    codeVerifier: fields.code_verifier,
    redirectUri: fields.redirect_uri,
  });
  if (!result.ok) {
    return oauthError(400, result.error);
  }
  return jsonResponse(
    {
      token: result.token,
      username: result.subject,
      permission: result.permission,
      expires: result.expiresAt.toISOString(),
    },
    { headers: { "cache-control": "no-store", pragma: "no-cache" } },
  );
}

function oauthError(status: number, error: string): Response {
  return jsonResponse({ error }, { status, headers: { "cache-control": "no-store" } });
}

import {
  type AuthorizeRequest,
  issueAuthCode,
  parseAuthorizeRequest,
  SELF_ISSUE_PERMISSION,
  TOKEN_TTL_DAYS,
} from "@minpm/registry-core";
import type { AccessContext } from "../context.ts";

/**
 * `minpm login` approval page (ADR-06 §3). Only requests that passed Access JWT verification arrive (`auth: "access"`).
 *
 *   GET  /-/web/authorize   approval page
 *   POST /-/web/authorize   approve or deny → 303 to `redirect_uri` (the code is carried only there)
 *
 * The token plaintext never appears on this page. The CLI receives the code and exchanges it itself at `/-/auth/token`.
 */

const MAX_FORM_BYTES = 4 * 1024;

const HTML_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  // The approval form submits only to itself, then redirects to a loopback address (Chrome also applies form-action to redirects).
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' http://127.0.0.1:*; frame-ancestors 'none'; base-uri 'none'",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  // no-referrer makes the browser send `Origin: null` on the approval form POST, so the CSRF check below always fails (the Fetch standard's "append a
  // request Origin header"). same-origin sends Origin and Referer only to the same origin, not to other sites.
  // The 303 response to 127.0.0.1 is separately no-referrer.
  "referrer-policy": "same-origin",
};

export function authorizePage(ctx: AccessContext): Response {
  const url = new URL(ctx.request.url);
  const parsed = parseAuthorizeRequest((key) => url.searchParams.get(key));
  if (!parsed.ok) {
    return errorPage(400, parsed.reason);
  }
  return htmlResponse(200, approvalPage(ctx, parsed.value));
}

export async function authorizeDecision(ctx: AccessContext): Promise<Response> {
  // CSRF: approval accepts only a form submitted from this registry page.
  if (ctx.request.headers.get("origin") !== ctx.registryUrl.origin) {
    return errorPage(403, "This request did not come from the approval page.");
  }
  const type = ctx.request.headers.get("content-type") ?? "";
  if (!type.toLowerCase().startsWith("application/x-www-form-urlencoded")) {
    return errorPage(415, "Unsupported form encoding.");
  }
  const body = await readLimited(ctx.request, MAX_FORM_BYTES);
  if (body === null) {
    return errorPage(413, "The form is too large.");
  }
  const form = new URLSearchParams(body);
  const parsed = parseAuthorizeRequest((key) => form.get(key));
  if (!parsed.ok) {
    return errorPage(400, parsed.reason);
  }
  const request = parsed.value;
  const target = new URL(request.redirectUri);
  switch (form.get("decision")) {
    case "approve": {
      const code = await issueAuthCode(ctx.auth, { subject: ctx.identity.email, request });
      target.searchParams.set("code", code);
      break;
    }
    case "deny":
      target.searchParams.set("error", "access_denied");
      break;
    default:
      return errorPage(400, "Choose approve or deny.");
  }
  target.searchParams.set("state", request.state);
  return new Response(null, {
    status: 303,
    headers: { location: target.href, "cache-control": "no-store", "referrer-policy": "no-referrer" },
  });
}

function approvalPage(ctx: AccessContext, request: AuthorizeRequest): string {
  const port = new URL(request.redirectUri).port;
  const days = TOKEN_TTL_DAYS[SELF_ISSUE_PERMISSION].default;
  const hidden = (name: string, value: string) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
  // The form action is a relative path, so it follows REGISTRY_URL's subpath.
  return page(
    "Approve minpm login",
    `<h1>Approve minpm login</h1>
<p>A <code>minpm login</code> on ${request.client === null ? "your computer" : `<strong>${escapeHtml(request.client)}</strong>`} is asking for a registry token.</p>
<dl>
  <dt>Signed in as</dt><dd>${escapeHtml(ctx.identity.email)}</dd>
  <dt>Registry</dt><dd>${escapeHtml(ctx.registryUrl.href)}</dd>
  <dt>Permission</dt><dd>${SELF_ISSUE_PERMISSION} (install packages)</dd>
  <dt>Expires</dt><dd>in ${days} days</dd>
  <dt>Returns to</dt><dd>127.0.0.1 port ${escapeHtml(port)}</dd>
</dl>
<p>Approve only if you started <code>minpm login</code> yourself just now.</p>
<form method="post" action="authorize">
  ${hidden("redirect_uri", request.redirectUri)}
  ${hidden("code_challenge", request.codeChallenge)}
  ${hidden("code_challenge_method", "S256")}
  ${hidden("state", request.state)}
  ${request.client === null ? "" : hidden("client", request.client)}
  <button type="submit" name="decision" value="approve">Approve</button>
  <button type="submit" name="decision" value="deny">Deny</button>
</form>`,
  );
}

function errorPage(status: number, message: string): Response {
  return htmlResponse(
    status,
    page(
      "minpm login failed",
      `<h1>minpm login failed</h1><p>${escapeHtml(message)}</p><p>Run <code>minpm login</code> again.</p>`,
    ),
  );
}

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 34rem; margin: 3rem auto; padding: 0 1rem; line-height: 1.5; }
  dt { font-weight: 600; } dd { margin: 0 0 .5rem; overflow-wrap: anywhere; }
  button { font: inherit; padding: .5rem 1.25rem; margin-right: .5rem; }
</style>
</head>
<body>
${body}
</body>
</html>`;
}

function htmlResponse(status: number, html: string): Response {
  return new Response(html, { status, headers: HTML_HEADERS });
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** Reads the body only up to `limit` bytes. Returns null if it exceeds that. */
async function readLimited(request: Request, limit: number): Promise<string | null> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > limit) {
    return null;
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  return bytes.byteLength > limit ? null : new TextDecoder().decode(bytes);
}

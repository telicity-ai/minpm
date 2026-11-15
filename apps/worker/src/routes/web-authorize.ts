import {
  type AuthorizeRequest,
  issueAuthCode,
  parseAuthorizeRequest,
  SELF_ISSUE_PERMISSION,
  TOKEN_TTL_DAYS,
} from "@minpm/registry-core";
import type { AccessContext } from "../context.ts";

/**
 * `minpm login` 승인 화면 (ADR-06 §3). Access JWT 검증을 통과한 요청만 온다(`auth: "access"`).
 *
 *   GET  /-/web/authorize   승인 화면
 *   POST /-/web/authorize   승인·거부 → `redirect_uri`로 303 (code는 여기에만 실린다)
 *
 * 토큰 원문은 이 화면에 나오지 않는다. CLI가 code를 받아 `/-/auth/token`에서 직접 교환한다.
 */

const MAX_FORM_BYTES = 4 * 1024;

const HTML_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "no-store",
  // 승인 폼은 자기 자신으로만 제출되고, 승인 뒤 loopback 주소로 리디렉션된다(Chrome은 form-action을 리디렉션에도 적용한다).
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' http://127.0.0.1:*; frame-ancestors 'none'; base-uri 'none'",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  // no-referrer로 두면 브라우저가 승인 폼 POST에 `Origin: null`을 보내 아래 CSRF 검사가 항상 실패한다(Fetch 표준의 "append a
  // request Origin header"). same-origin은 같은 origin에만 Origin·Referer를 보내고 다른 사이트에는 보내지 않는다.
  // 127.0.0.1로 가는 303 응답은 따로 no-referrer다.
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
  // CSRF: 승인은 이 레지스트리 화면에서 제출한 폼만 받는다.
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
  // 폼 action은 상대 경로라 REGISTRY_URL의 하위 경로를 그대로 따른다.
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

/** 본문을 `limit` 바이트까지만 읽는다. 넘으면 null. */
async function readLimited(request: Request, limit: number): Promise<string | null> {
  const length = Number(request.headers.get("content-length") ?? "0");
  if (length > limit) {
    return null;
  }
  const bytes = new Uint8Array(await request.arrayBuffer());
  return bytes.byteLength > limit ? null : new TextDecoder().decode(bytes);
}

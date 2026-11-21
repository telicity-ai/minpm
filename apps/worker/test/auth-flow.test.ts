import { env } from "cloudflare:workers";
import { createLoginRequest } from "@minpm/registry-core";
import { generateKeyPair } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleRequest } from "../src/app.ts";
import { ACCESS, createFlowApp, ORIGIN, REDIRECT } from "./support/auth-flow-fixture.ts";

/**
 * `minpm login` endpoints (ADR-06 §3, §6).
 * Goes through the real route table, gate, and Access verification code. Only the Access JWT signing key and token store are test doubles.
 */

type FlowApp = Awaited<ReturnType<typeof createFlowApp>>;

async function loginParams() {
  const login = await createLoginRequest();
  const params = new URLSearchParams({
    redirect_uri: REDIRECT,
    code_challenge: login.codeChallenge,
    code_challenge_method: "S256",
    state: login.state,
    client: "dev-laptop",
  });
  return { login, params };
}

async function approve(app: FlowApp, params: URLSearchParams, decision = "approve") {
  const form = new URLSearchParams(params);
  form.set("decision", decision);
  return app.send("POST", "/-/web/authorize", {
    headers: {
      "cf-access-jwt-assertion": await app.accessJwt(),
      origin: ORIGIN,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: form.toString(),
  });
}

function exchange(app: FlowApp, body: Record<string, unknown>, contentType = "application/json") {
  return app.send("POST", "/-/auth/token", {
    headers: { "content-type": contentType },
    body: JSON.stringify(body),
  });
}

async function approvedCode(app: FlowApp) {
  const { login, params } = await loginParams();
  const res = await approve(app, params);
  const location = new URL(res.headers.get("location") ?? "");
  return { login, code: location.searchParams.get("code") ?? "" };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("full login flow", () => {
  it("approve → exchange the code → whoami with the token", async () => {
    const app = await createFlowApp();
    const { login, params } = await loginParams();

    const page = await app.send("GET", `/-/web/authorize?${params}`, {
      headers: { "cf-access-jwt-assertion": await app.accessJwt() },
    });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("dev@example.com");
    expect(html).toContain("dev-laptop");
    expect(html).toContain("53682");
    expect(html).not.toMatch(/minpm_[a-z2-7]{16}_/);

    const redirect = await approve(app, params);
    expect(redirect.status).toBe(303);
    const location = new URL(redirect.headers.get("location") ?? "");
    expect(location.origin + location.pathname).toBe(REDIRECT);
    expect(location.searchParams.get("state")).toBe(login.state);
    const code = location.searchParams.get("code");
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/);

    const res = await exchange(app, {
      grant_type: "authorization_code",
      code,
      code_verifier: login.codeVerifier,
      redirect_uri: REDIRECT,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { token: string; username: string; permission: string; expires: string };
    expect(body.token).toMatch(/^minpm_[a-z2-7]{16}_[0-9A-Za-z]{43}$/);
    expect(body).toMatchObject({ username: "dev@example.com", permission: "read" });

    const whoami = await app.send("GET", "/-/whoami", { headers: { authorization: `Bearer ${body.token}` } });
    expect(whoami.status).toBe(200);
    expect(await whoami.json()).toEqual({ username: "dev@example.com" });

    // It is a read token, so publish is blocked (ADR-06 §5).
    const publish = await app.send("PUT", "/@acme/ui", {
      headers: { authorization: `Bearer ${body.token}`, "content-type": "application/json" },
      body: "{}",
    });
    expect(publish.status).toBe(403);
  });

  it("denying returns error=access_denied with no code", async () => {
    const app = await createFlowApp();
    const { login, params } = await loginParams();
    const res = await approve(app, params, "deny");
    expect(res.status).toBe(303);
    const location = new URL(res.headers.get("location") ?? "");
    expect(location.searchParams.get("error")).toBe("access_denied");
    expect(location.searchParams.get("state")).toBe(login.state);
    expect(location.searchParams.has("code")).toBe(false);
  });
});

describe("INV-4: auth endpoints do not build package-data adapters (ADR-06 §6)", () => {
  it("the approval page, approval, and exchange all do not call makeContext", async () => {
    const app = await createFlowApp();
    const { login, params } = await loginParams();
    await app.send("GET", `/-/web/authorize?${params}`, {
      headers: { "cf-access-jwt-assertion": await app.accessJwt() },
    });
    const { code } = await approvedCode(app);
    await exchange(app, {
      grant_type: "authorization_code",
      code,
      code_verifier: login.codeVerifier,
      redirect_uri: REDIRECT,
    });
    await app.send("GET", `/-/web/authorize?${params}`);
    expect(app.calls.makeContext).toBe(0);
  });
});

describe("Access JWT verification (fail-closed)", () => {
  const cases: [string, (app: FlowApp) => Promise<Record<string, string>>][] = [
    ["missing header", async () => ({})],
    ["a value that is not a JWT", async () => ({ "cf-access-jwt-assertion": "not-a-jwt" })],
    ["cookie only", async (app) => ({ cookie: `CF_Authorization=${await app.accessJwt()}` })],
    [
      "different aud",
      async (app) => ({ "cf-access-jwt-assertion": await app.accessJwt({}, { audience: "b2".repeat(32) }) }),
    ],
    [
      "different iss",
      async (app) => ({
        "cf-access-jwt-assertion": await app.accessJwt({}, { issuer: "https://evil.cloudflareaccess.com" }),
      }),
    ],
    ["expired", async (app) => ({ "cf-access-jwt-assertion": await app.accessJwt({}, { expiresIn: "-1m" }) })],
    ["no email (service token)", async (app) => ({ "cf-access-jwt-assertion": await app.accessJwt({ email: null }) })],
    ["email is not a string", async (app) => ({ "cf-access-jwt-assertion": await app.accessJwt({ email: 1 }) })],
    [
      "signed with another key",
      async (app) => {
        const { privateKey } = await generateKeyPair("RS256");
        return { "cf-access-jwt-assertion": await app.accessJwt({}, { key: privateKey }) };
      },
    ],
  ];

  it.each(cases)("%s → 403 and does not touch auth state", async (_name, headers) => {
    const app = await createFlowApp();
    const { params } = await loginParams();
    const get = await app.send("GET", `/-/web/authorize?${params}`, { headers: await headers(app) });
    expect(get.status).toBe(403);

    const saveAuthCode = vi.spyOn(app.store, "saveAuthCode");
    const form = new URLSearchParams(params);
    form.set("decision", "approve");
    const post = await app.send("POST", "/-/web/authorize", {
      headers: { ...(await headers(app)), origin: ORIGIN, "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    expect(post.status).toBe(403);
    expect(post.headers.has("location")).toBe(false);
    expect(saveAuthCode).not.toHaveBeenCalled();
  });

  it("without Access config, even a valid JWT is 403", async () => {
    const app = await createFlowApp({ access: null });
    const { params } = await loginParams();
    const res = await app.send("GET", `/-/web/authorize?${params}`, {
      headers: { "cf-access-jwt-assertion": await app.accessJwt() },
    });
    expect(res.status).toBe(403);
  });
});

describe("approval page and approval request", () => {
  it("the approval page blocks caching and framing", async () => {
    const app = await createFlowApp();
    const { params } = await loginParams();
    const res = await app.send("GET", `/-/web/authorize?${params}`, {
      headers: { "cf-access-jwt-assertion": await app.accessJwt() },
    });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    // no-referrer makes the browser send `Origin: null` on the approval POST, so approval would always be 403.
    expect(res.headers.get("referrer-policy")).toBe("same-origin");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });

  it("the email is HTML-escaped", async () => {
    const app = await createFlowApp();
    const { params } = await loginParams();
    const res = await app.send("GET", `/-/web/authorize?${params}`, {
      headers: { "cf-access-jwt-assertion": await app.accessJwt({ email: '<img src=x onerror="x">@example.com' }) },
    });
    const html = await res.text();
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

  it.each([
    ["an external redirect_uri", { redirect_uri: "https://evil.example/" }],
    ["plain PKCE", { code_challenge_method: "plain" }],
  ])("%s does not redirect and shows a 400 page", async (_name, overrides) => {
    const app = await createFlowApp();
    const { params } = await loginParams();
    for (const [key, value] of Object.entries(overrides)) params.set(key, value);

    const get = await app.send("GET", `/-/web/authorize?${params}`, {
      headers: { "cf-access-jwt-assertion": await app.accessJwt() },
    });
    expect(get.status).toBe(400);

    const post = await approve(app, params);
    expect(post.status).toBe(400);
    expect(post.headers.has("location")).toBe(false);
  });

  it.each([
    ["no Origin", undefined],
    ["a different Origin", "https://evil.example"],
    ["Origin: null (no-referrer page or sandbox iframe)", "null"],
  ])("CSRF: approval with %s is 403", async (_name, origin) => {
    const app = await createFlowApp();
    const { params } = await loginParams();
    const form = new URLSearchParams(params);
    form.set("decision", "approve");
    const headers: Record<string, string> = {
      "cf-access-jwt-assertion": await app.accessJwt(),
      "content-type": "application/x-www-form-urlencoded",
    };
    if (origin !== undefined) headers.origin = origin;
    const res = await app.send("POST", "/-/web/authorize", { headers, body: form.toString() });
    expect(res.status).toBe(403);
    expect(res.headers.has("location")).toBe(false);
  });

  it("is 400 without a decision", async () => {
    const app = await createFlowApp();
    const { params } = await loginParams();
    const res = await approve(app, params, "maybe");
    expect(res.status).toBe(400);
  });
});

describe("POST /-/auth/token", () => {
  it("the same code can be exchanged only once", async () => {
    const app = await createFlowApp();
    const { login, code } = await approvedCode(app);
    const body = { grant_type: "authorization_code", code, code_verifier: login.codeVerifier, redirect_uri: REDIRECT };
    expect((await exchange(app, body)).status).toBe(200);
    const again = await exchange(app, body);
    expect(again.status).toBe(400);
    expect(await again.json()).toEqual({ error: "invalid_grant" });
  });

  it("a different code_verifier is invalid_grant", async () => {
    const app = await createFlowApp();
    const { code } = await approvedCode(app);
    const other = await createLoginRequest();
    const res = await exchange(app, {
      grant_type: "authorization_code",
      code,
      code_verifier: other.codeVerifier,
      redirect_uri: REDIRECT,
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_grant" });
  });

  it.each([
    ["a non-JSON content-type", { grant_type: "authorization_code" }, "text/plain", 415, "invalid_request"],
    ["a different grant_type", { grant_type: "password" }, "application/json", 400, "unsupported_grant_type"],
    ["missing fields", { grant_type: "authorization_code" }, "application/json", 400, "invalid_request"],
  ])("%s → %i", async (_name, body, contentType, status, error) => {
    const app = await createFlowApp();
    const res = await exchange(app, body, contentType);
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error });
  });

  it("a body over 4 KiB is 413", async () => {
    const app = await createFlowApp();
    const res = await exchange(app, { grant_type: "authorization_code", padding: "x".repeat(5000) });
    expect(res.status).toBe(413);
  });

  it("over the request limit is 429 and does not reach the handler", async () => {
    const app = await createFlowApp({ rateLimit: "limited" });
    const takeAuthCode = vi.spyOn(app.store, "takeAuthCode");
    const res = await exchange(app, { grant_type: "authorization_code" });
    expect(res.status).toBe(429);
    expect(app.calls.rateLimit).toEqual(["auth.token"]);
    expect(takeAuthCode).not.toHaveBeenCalled();
  });

  it("is 503 when the request limit cannot be checked (fail-closed)", async () => {
    const app = await createFlowApp({ rateLimit: "unavailable" });
    const res = await exchange(app, { grant_type: "authorization_code" });
    expect(res.status).toBe(503);
  });

  it("neither a failed nor a successful exchange logs the code, verifier, or token", async () => {
    const logs: unknown[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logs.push(args);
      });
    }
    const app = await createFlowApp();
    const { login, code } = await approvedCode(app);
    const body = { grant_type: "authorization_code", code, code_verifier: login.codeVerifier, redirect_uri: REDIRECT };
    const { token } = (await (await exchange(app, body)).json()) as { token: string };
    await exchange(app, body);
    const text = JSON.stringify(logs);
    for (const secret of [code, login.codeVerifier, token]) {
      expect(text).not.toContain(secret);
    }
  });
});

describe("real app wiring (app.ts)", () => {
  const realEnv: Env = { ...env, REGISTRY_URL: "" };

  it("the approval page is 403 on a deploy that did not configure Access", async () => {
    const res = await handleRequest(new Request(`${ORIGIN}/-/web/authorize`), realEnv);
    expect(res.status).toBe(403);
  });

  it("even with Access configured, a JWT with a bad signature is 403", async () => {
    const res = await handleRequest(
      new Request(`${ORIGIN}/-/web/authorize`, { headers: { "cf-access-jwt-assertion": "a.b.c" } }),
      { ...realEnv, ACCESS_TEAM_DOMAIN: ACCESS.teamDomain, ACCESS_AUD: ACCESS.audience },
    );
    expect(res.status).toBe(403);
  });

  it("reaches the exchange handler through the Rate Limiting binding", async () => {
    const res = await handleRequest(
      new Request(`${ORIGIN}/-/auth/token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
      realEnv,
    );
    expect(res.status).toBe(400);
  });

  it("is 503 without the Rate Limiting binding", async () => {
    const { AUTH_RATE_LIMIT: _omit, ...withoutLimiter } = realEnv;
    const res = await handleRequest(
      new Request(`${ORIGIN}/-/auth/token`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
      withoutLimiter as Env,
    );
    expect(res.status).toBe(503);
  });
});

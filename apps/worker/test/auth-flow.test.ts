import { env } from "cloudflare:workers";
import { createLoginRequest } from "@minpm/registry-core";
import { generateKeyPair } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleRequest } from "../src/app.ts";
import { ACCESS, createFlowApp, ORIGIN, REDIRECT } from "./support/auth-flow-fixture.ts";

/**
 * `minpm login` 엔드포인트 (ADR-06 §3, §6).
 * 실제 라우트 테이블·게이트·Access 검증 코드를 지나고, Access JWT 서명 키와 토큰 저장소만 테스트용이다.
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

describe("로그인 전체 흐름", () => {
  it("승인 → code 교환 → 받은 토큰으로 whoami", async () => {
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

    // read 토큰이라 게시는 막힌다 (ADR-06 §5).
    const publish = await app.send("PUT", "/@acme/ui", {
      headers: { authorization: `Bearer ${body.token}`, "content-type": "application/json" },
      body: "{}",
    });
    expect(publish.status).toBe(403);
  });

  it("거부하면 code 없이 error=access_denied로 돌아간다", async () => {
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

describe("INV-4: auth 엔드포인트는 패키지 데이터 어댑터를 만들지 않는다 (ADR-06 §6)", () => {
  it("승인 화면·승인·교환 모두 makeContext를 부르지 않는다", async () => {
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

describe("Access JWT 검증 (fail-closed)", () => {
  const cases: [string, (app: FlowApp) => Promise<Record<string, string>>][] = [
    ["헤더 없음", async () => ({})],
    ["형식이 아닌 값", async () => ({ "cf-access-jwt-assertion": "not-a-jwt" })],
    ["쿠키만 있음", async (app) => ({ cookie: `CF_Authorization=${await app.accessJwt()}` })],
    [
      "다른 aud",
      async (app) => ({ "cf-access-jwt-assertion": await app.accessJwt({}, { audience: "b2".repeat(32) }) }),
    ],
    [
      "다른 iss",
      async (app) => ({
        "cf-access-jwt-assertion": await app.accessJwt({}, { issuer: "https://evil.cloudflareaccess.com" }),
      }),
    ],
    ["만료", async (app) => ({ "cf-access-jwt-assertion": await app.accessJwt({}, { expiresIn: "-1m" }) })],
    ["email 없음(service token)", async (app) => ({ "cf-access-jwt-assertion": await app.accessJwt({ email: null }) })],
    ["email이 문자열이 아님", async (app) => ({ "cf-access-jwt-assertion": await app.accessJwt({ email: 1 }) })],
    [
      "다른 키로 서명",
      async (app) => {
        const { privateKey } = await generateKeyPair("RS256");
        return { "cf-access-jwt-assertion": await app.accessJwt({}, { key: privateKey }) };
      },
    ],
  ];

  it.each(cases)("%s → 403, auth 상태를 건드리지 않는다", async (_name, headers) => {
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

  it("Access 설정이 없으면 올바른 JWT도 403", async () => {
    const app = await createFlowApp({ access: null });
    const { params } = await loginParams();
    const res = await app.send("GET", `/-/web/authorize?${params}`, {
      headers: { "cf-access-jwt-assertion": await app.accessJwt() },
    });
    expect(res.status).toBe(403);
  });
});

describe("승인 화면과 승인 요청", () => {
  it("승인 화면은 캐시·프레임 삽입을 막는다", async () => {
    const app = await createFlowApp();
    const { params } = await loginParams();
    const res = await app.send("GET", `/-/web/authorize?${params}`, {
      headers: { "cf-access-jwt-assertion": await app.accessJwt() },
    });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
    // no-referrer면 브라우저가 승인 POST에 `Origin: null`을 보내 승인이 늘 403이 된다.
    expect(res.headers.get("referrer-policy")).toBe("same-origin");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
  });

  it("이메일은 HTML로 이스케이프된다", async () => {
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
    ["외부 redirect_uri", { redirect_uri: "https://evil.example/" }],
    ["plain PKCE", { code_challenge_method: "plain" }],
  ])("%s는 리디렉션하지 않고 400 화면", async (_name, overrides) => {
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
    ["Origin 없음", undefined],
    ["다른 Origin", "https://evil.example"],
    ["Origin: null(no-referrer 페이지·sandbox iframe)", "null"],
  ])("CSRF: %s인 승인은 403", async (_name, origin) => {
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

  it("decision이 없으면 400", async () => {
    const app = await createFlowApp();
    const { params } = await loginParams();
    const res = await approve(app, params, "maybe");
    expect(res.status).toBe(400);
  });
});

describe("POST /-/auth/token", () => {
  it("같은 code는 한 번만 바꿀 수 있다", async () => {
    const app = await createFlowApp();
    const { login, code } = await approvedCode(app);
    const body = { grant_type: "authorization_code", code, code_verifier: login.codeVerifier, redirect_uri: REDIRECT };
    expect((await exchange(app, body)).status).toBe(200);
    const again = await exchange(app, body);
    expect(again.status).toBe(400);
    expect(await again.json()).toEqual({ error: "invalid_grant" });
  });

  it("다른 code_verifier는 invalid_grant", async () => {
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
    ["JSON이 아닌 content-type", { grant_type: "authorization_code" }, "text/plain", 415, "invalid_request"],
    ["다른 grant_type", { grant_type: "password" }, "application/json", 400, "unsupported_grant_type"],
    ["필드 없음", { grant_type: "authorization_code" }, "application/json", 400, "invalid_request"],
  ])("%s → %i", async (_name, body, contentType, status, error) => {
    const app = await createFlowApp();
    const res = await exchange(app, body, contentType);
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error });
  });

  it("본문이 4 KiB를 넘으면 413", async () => {
    const app = await createFlowApp();
    const res = await exchange(app, { grant_type: "authorization_code", padding: "x".repeat(5000) });
    expect(res.status).toBe(413);
  });

  it("요청 상한을 넘으면 429이고 핸들러에 닿지 않는다", async () => {
    const app = await createFlowApp({ rateLimit: "limited" });
    const takeAuthCode = vi.spyOn(app.store, "takeAuthCode");
    const res = await exchange(app, { grant_type: "authorization_code" });
    expect(res.status).toBe(429);
    expect(app.calls.rateLimit).toEqual(["auth.token"]);
    expect(takeAuthCode).not.toHaveBeenCalled();
  });

  it("요청 상한을 확인할 수 없으면 503 (fail-closed)", async () => {
    const app = await createFlowApp({ rateLimit: "unavailable" });
    const res = await exchange(app, { grant_type: "authorization_code" });
    expect(res.status).toBe(503);
  });

  it("교환 실패와 성공 모두 code·verifier·토큰을 로그에 남기지 않는다", async () => {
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

describe("실제 앱 조립 (app.ts)", () => {
  const realEnv: Env = { ...env, REGISTRY_URL: "" };

  it("Access를 설정하지 않은 배포에서 승인 화면은 403", async () => {
    const res = await handleRequest(new Request(`${ORIGIN}/-/web/authorize`), realEnv);
    expect(res.status).toBe(403);
  });

  it("Access를 설정해도 서명이 맞지 않는 JWT는 403", async () => {
    const res = await handleRequest(
      new Request(`${ORIGIN}/-/web/authorize`, { headers: { "cf-access-jwt-assertion": "a.b.c" } }),
      { ...realEnv, ACCESS_TEAM_DOMAIN: ACCESS.teamDomain, ACCESS_AUD: ACCESS.audience },
    );
    expect(res.status).toBe(403);
  });

  it("Rate Limiting 바인딩을 거쳐 교환 핸들러에 닿는다", async () => {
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

  it("Rate Limiting 바인딩이 없으면 503", async () => {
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

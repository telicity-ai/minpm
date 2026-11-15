import { env } from "cloudflare:workers";
import { generateKeyPair } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleRequest } from "../src/app.ts";
import { createFlowApp, ORIGIN } from "./support/auth-flow-fixture.ts";

/**
 * CI OIDC 교환 (ADR-07). npm CLI의 trusted publishing과 같은 요청을 보낸다:
 * `POST /-/npm/v1/oidc/token/exchange/package/<escapedName>`, `Authorization: Bearer <GitHub OIDC JWT>`, 본문 없음.
 * 실제 라우트 테이블·게이트·GitHub 검증 코드를 지나고, 서명 키와 토큰 저장소만 테스트용이다.
 */

type FlowApp = Awaited<ReturnType<typeof createFlowApp>>;

const EXCHANGE = "/-/npm/v1/oidc/token/exchange/package/@acme%2fui";
const NOW = new Date("2026-01-01T00:00:00.000Z");

async function appWithPolicy(options: Parameters<typeof createFlowApp>[0] = {}) {
  const app = await createFlowApp(options);
  const policy = app.store.addTrustedPublisher({
    packageName: "@acme/ui",
    provider: "github",
    owner: "acme",
    repository: "ui",
    workflow: "release.yml",
    environment: null,
    createdAt: NOW,
  });
  return { app, policy };
}

function exchange(app: FlowApp, jwt: string | null, path = EXCHANGE, method = "POST") {
  return app.send(method, path, { headers: jwt === null ? {} : { authorization: `Bearer ${jwt}` } });
}

async function expectRejected(res: Response) {
  expect(res.status).toBe(401);
  expect(res.headers.get("cache-control")).toBe("no-store");
  const body = (await res.json()) as Record<string, unknown>;
  // npm CLI는 `message`만 읽는다. 실패 이유는 구분하지 않는다.
  expect(body).toEqual({ error: "unauthorized", message: "OIDC token exchange error - unauthorized" });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("교환 성공", () => {
  it("정책에 맞는 JWT는 그 패키지에만 쓸 수 있는 publish 토큰이 된다", async () => {
    const { app } = await appWithPolicy();
    const res = await exchange(app, await app.oidcJwt());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { token: string };
    expect(Object.keys(body)).toEqual(["token"]);
    expect(body.token).toMatch(/^minpm_[a-z2-7]{16}_[0-9A-Za-z]{43}$/);
    const auth = { authorization: `Bearer ${body.token}` };

    const whoami = await app.send("GET", "/-/whoami", { headers: auth });
    expect(await whoami.json()).toEqual({ username: "github:acme/ui" });

    // 그 패키지는 인증·권한을 통과한다(패키지가 없어 404). 다른 패키지와 다른 scope는 403이다.
    expect((await app.send("GET", "/@acme%2fui", { headers: auth })).status).toBe(404);
    expect((await app.send("GET", "/@acme%2fother", { headers: auth })).status).toBe(403);
    expect((await app.send("GET", "/@beta%2fui", { headers: auth })).status).toBe(403);
    expect((await app.send("PUT", "/@acme%2fother", { headers: auth, body: "{}" })).status).toBe(403);
  });

  it("@scope/name 형태의 경로도 같은 라우트다", async () => {
    const { app } = await appWithPolicy();
    const res = await exchange(app, await app.oidcJwt(), "/-/npm/v1/oidc/token/exchange/package/@acme/ui");
    expect(res.status).toBe(200);
  });

  it("environment를 지정한 정책은 environment 클레임이 같아야 한다", async () => {
    const app = await createFlowApp();
    app.store.addTrustedPublisher({
      packageName: "@acme/ui",
      provider: "github",
      owner: "acme",
      repository: "ui",
      workflow: "release.yml",
      environment: "release",
      createdAt: NOW,
    });
    expect((await exchange(app, await app.oidcJwt())).status).toBe(200);
    await expectRejected(await exchange(app, await app.oidcJwt({ environment: "staging" })));
    await expectRejected(await exchange(app, await app.oidcJwt({ environment: null })));
  });
});

describe("JWT 검증 (fail-closed)", () => {
  it.each([
    ["다른 aud", { audience: "npm:registry.npmjs.org" }],
    ["aud에 경로가 붙음", { audience: "npm:registry.test/npm" }],
    ["다른 iss", { issuer: "https://token.actions.example.com" }],
    ["만료", { expiresIn: Math.floor(Date.now() / 1000) - 60 }],
  ] as const)("%s는 401이고 신뢰 정책을 조회하지 않는다", async (_name, options) => {
    const { app } = await appWithPolicy();
    const lookup = vi.spyOn(app.store, "findTrustedPublishers");
    await expectRejected(await exchange(app, await app.oidcJwt({}, options)));
    expect(lookup).not.toHaveBeenCalled();
  });

  it("다른 키로 서명한 JWT는 401", async () => {
    const { app } = await appWithPolicy();
    const { privateKey } = await generateKeyPair("RS256");
    await expectRejected(await exchange(app, await app.oidcJwt({}, { key: privateKey })));
  });

  it.each(["jti", "sub", "repository", "repository_owner", "workflow_ref", "runner_environment"])(
    "%s 클레임이 없으면 401",
    async (claim) => {
      const { app } = await appWithPolicy();
      await expectRejected(await exchange(app, await app.oidcJwt({ [claim]: null })));
    },
  );

  it("클레임에 제어 문자가 있으면 401", async () => {
    const { app } = await appWithPolicy();
    await expectRejected(await exchange(app, await app.oidcJwt({ environment: "re\nlease" })));
  });

  it.each([
    ["Authorization 없음", null],
    ["JWT가 아닌 값", "not-a-jwt"],
  ])("%s는 401", async (_name, jwt) => {
    const { app } = await appWithPolicy();
    await expectRejected(await exchange(app, jwt));
  });

  it("minpm 토큰을 Bearer로 보내도 교환하지 않는다", async () => {
    const { app } = await appWithPolicy();
    const first = (await (await exchange(app, await app.oidcJwt())).json()) as { token: string };
    await expectRejected(await exchange(app, first.token));
  });
});

describe("신뢰 정책", () => {
  it.each([
    ["다른 저장소", { repository: "acme/web", workflow_ref: "acme/web/.github/workflows/release.yml@refs/heads/main" }],
    ["다른 workflow", { workflow_ref: "acme/ui/.github/workflows/ci.yml@refs/heads/main" }],
    [
      "다른 owner",
      {
        repository_owner: "evil",
        repository: "evil/ui",
        workflow_ref: "evil/ui/.github/workflows/release.yml@refs/heads/main",
      },
    ],
    ["self-hosted runner", { runner_environment: "self-hosted" }],
  ])("%s는 401", async (_name, claims) => {
    const { app } = await appWithPolicy();
    await expectRejected(await exchange(app, await app.oidcJwt(claims)));
  });

  it("정책이 없는 패키지는 401", async () => {
    const { app } = await appWithPolicy();
    await expectRejected(
      await exchange(app, await app.oidcJwt(), "/-/npm/v1/oidc/token/exchange/package/@acme%2fother"),
    );
  });

  it("같은 JWT는 두 번 교환할 수 없다", async () => {
    const { app } = await appWithPolicy();
    const jwt = await app.oidcJwt();
    expect((await exchange(app, jwt)).status).toBe(200);
    await expectRejected(await exchange(app, jwt));
  });
});

describe("게이트", () => {
  it("요청 상한을 넘으면 429이고 JWT·정책을 보지 않는다", async () => {
    const { app } = await appWithPolicy({ rateLimit: "limited" });
    const lookup = vi.spyOn(app.store, "findTrustedPublishers");
    const res = await exchange(app, await app.oidcJwt());
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
    expect(lookup).not.toHaveBeenCalled();
    expect(app.calls.rateLimit).toEqual(["oidc.exchange"]);
  });

  it("요청 상한을 확인할 수 없으면 503 (fail-closed)", async () => {
    const { app } = await appWithPolicy({ rateLimit: "unavailable" });
    expect((await exchange(app, await app.oidcJwt())).status).toBe(503);
  });

  it("게시 이름 규칙에 맞지 않는 패키지 이름은 400", async () => {
    const { app } = await appWithPolicy();
    const res = await exchange(app, await app.oidcJwt(), "/-/npm/v1/oidc/token/exchange/package/@acme%2fUI");
    expect(res.status).toBe(400);
  });

  it("POST 밖의 메서드는 405", async () => {
    const { app } = await appWithPolicy();
    const res = await exchange(app, await app.oidcJwt(), EXCHANGE, "GET");
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("POST");
  });

  it("INV-4: 성공·실패 모두 패키지 데이터 어댑터를 만들지 않는다", async () => {
    const { app } = await appWithPolicy();
    await exchange(app, await app.oidcJwt());
    await exchange(app, await app.oidcJwt({ runner_environment: "self-hosted" }));
    await exchange(app, "not-a-jwt");
    expect(app.calls.makeContext).toBe(0);
  });

  it("하위 경로 REGISTRY_URL에서는 호스트 루트의 교환 경로가 레지스트리 밖이다 (ADR-07 §2)", async () => {
    const { app } = await appWithPolicy({ registryUrl: `${ORIGIN}/npm/` });
    const jwt = await app.oidcJwt();
    expect((await exchange(app, jwt)).status).toBe(404);
  });

  it("JWT와 발급한 토큰을 로그에 남기지 않고, 거부 이유는 남긴다", async () => {
    const logs: unknown[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logs.push(args);
      });
    }
    const { app } = await appWithPolicy();
    const good = await app.oidcJwt();
    const { token } = (await (await exchange(app, good)).json()) as { token: string };
    const wrongWorkflow = await app.oidcJwt({ workflow_ref: "acme/ui/.github/workflows/ci.yml@refs/heads/main" });
    await exchange(app, wrongWorkflow);
    await exchange(app, good);
    const text = JSON.stringify(logs);
    for (const secret of [good, wrongWorkflow, token, token.split("_")[2] as string]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain('"stage":"policy"');
    expect(text).toContain("acme/ui/.github/workflows/ci.yml@refs/heads/main");
    expect(text).toContain('"stage":"replay"');
  });
});

describe("실제 앱 조립 (app.ts)", () => {
  const realEnv: Env = { ...env, REGISTRY_URL: "" };

  it("Rate Limiting 바인딩을 거쳐 GitHub 검증에 닿고, 형식이 틀린 JWT는 401", async () => {
    // 헤더를 해석할 수 없는 JWT라 원격 JWKS를 조회하기 전에 거부된다(테스트가 네트워크에 닿지 않는다).
    const res = await handleRequest(
      new Request(`${ORIGIN}${EXCHANGE}`, { method: "POST", headers: { authorization: "Bearer a.b.c" } }),
      realEnv,
    );
    expect(res.status).toBe(401);
  });

  it("Rate Limiting 바인딩이 없으면 503", async () => {
    const { AUTH_RATE_LIMIT: _omit, ...withoutLimiter } = realEnv;
    const res = await handleRequest(new Request(`${ORIGIN}${EXCHANGE}`, { method: "POST" }), withoutLimiter as Env);
    expect(res.status).toBe(503);
  });
});

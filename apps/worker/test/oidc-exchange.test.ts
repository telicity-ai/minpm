import { env } from "cloudflare:workers";
import { generateKeyPair } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import { handleRequest } from "../src/app.ts";
import { createFlowApp, ORIGIN } from "./support/auth-flow-fixture.ts";

/**
 * CI OIDC exchange (ADR-07). Sends the same request as npm CLI trusted publishing:
 * `POST /-/npm/v1/oidc/token/exchange/package/<escapedName>`, `Authorization: Bearer <GitHub OIDC JWT>`, no body.
 * Goes through the real route table, gate, and GitHub verification code. Only the signing key and token store are test doubles.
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
  // The npm CLI reads only `message`. Failure reasons are not distinguished.
  expect(body).toEqual({ error: "unauthorized", message: "OIDC token exchange error - unauthorized" });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("exchange success", () => {
  it("a JWT that matches policy becomes a publish token usable only for that package", async () => {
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

    // That package passes authentication and permission (404 because the package does not exist). Another package and another scope are 403.
    expect((await app.send("GET", "/@acme%2fui", { headers: auth })).status).toBe(404);
    expect((await app.send("GET", "/@acme%2fother", { headers: auth })).status).toBe(403);
    expect((await app.send("GET", "/@beta%2fui", { headers: auth })).status).toBe(403);
    expect((await app.send("PUT", "/@acme%2fother", { headers: auth, body: "{}" })).status).toBe(403);
  });

  it("an @scope/name path is the same route", async () => {
    const { app } = await appWithPolicy();
    const res = await exchange(app, await app.oidcJwt(), "/-/npm/v1/oidc/token/exchange/package/@acme/ui");
    expect(res.status).toBe(200);
  });

  it("a policy that sets environment requires the same environment claim", async () => {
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

describe("JWT verification (fail-closed)", () => {
  it.each([
    ["different aud", { audience: "npm:registry.npmjs.org" }],
    ["aud with a path", { audience: "npm:registry.test/npm" }],
    ["different iss", { issuer: "https://token.actions.example.com" }],
    ["expired", { expiresIn: Math.floor(Date.now() / 1000) - 60 }],
  ] as const)("%s is 401 and does not look up the trust policy", async (_name, options) => {
    const { app } = await appWithPolicy();
    const lookup = vi.spyOn(app.store, "findTrustedPublishers");
    await expectRejected(await exchange(app, await app.oidcJwt({}, options)));
    expect(lookup).not.toHaveBeenCalled();
  });

  it("a JWT signed with another key is 401", async () => {
    const { app } = await appWithPolicy();
    const { privateKey } = await generateKeyPair("RS256");
    await expectRejected(await exchange(app, await app.oidcJwt({}, { key: privateKey })));
  });

  it.each(["jti", "sub", "repository", "repository_owner", "workflow_ref", "runner_environment"])(
    "missing %s claim is 401",
    async (claim) => {
      const { app } = await appWithPolicy();
      await expectRejected(await exchange(app, await app.oidcJwt({ [claim]: null })));
    },
  );

  it("a control character in a claim is 401", async () => {
    const { app } = await appWithPolicy();
    await expectRejected(await exchange(app, await app.oidcJwt({ environment: "re\nlease" })));
  });

  it.each([
    ["no Authorization", null],
    ["a value that is not a JWT", "not-a-jwt"],
  ])("%s is 401", async (_name, jwt) => {
    const { app } = await appWithPolicy();
    await expectRejected(await exchange(app, jwt));
  });

  it("does not exchange a minpm token sent as a Bearer", async () => {
    const { app } = await appWithPolicy();
    const first = (await (await exchange(app, await app.oidcJwt())).json()) as { token: string };
    await expectRejected(await exchange(app, first.token));
  });
});

describe("trust policy", () => {
  it.each([
    [
      "different repository",
      { repository: "acme/web", workflow_ref: "acme/web/.github/workflows/release.yml@refs/heads/main" },
    ],
    ["different workflow", { workflow_ref: "acme/ui/.github/workflows/ci.yml@refs/heads/main" }],
    [
      "different owner",
      {
        repository_owner: "evil",
        repository: "evil/ui",
        workflow_ref: "evil/ui/.github/workflows/release.yml@refs/heads/main",
      },
    ],
    ["self-hosted runner", { runner_environment: "self-hosted" }],
  ])("%s is 401", async (_name, claims) => {
    const { app } = await appWithPolicy();
    await expectRejected(await exchange(app, await app.oidcJwt(claims)));
  });

  it("a package with no policy is 401", async () => {
    const { app } = await appWithPolicy();
    await expectRejected(
      await exchange(app, await app.oidcJwt(), "/-/npm/v1/oidc/token/exchange/package/@acme%2fother"),
    );
  });

  it("the same JWT cannot be exchanged twice", async () => {
    const { app } = await appWithPolicy();
    const jwt = await app.oidcJwt();
    expect((await exchange(app, jwt)).status).toBe(200);
    await expectRejected(await exchange(app, jwt));
  });
});

describe("gate", () => {
  it("over the request limit is 429 and does not look at the JWT or policy", async () => {
    const { app } = await appWithPolicy({ rateLimit: "limited" });
    const lookup = vi.spyOn(app.store, "findTrustedPublishers");
    const res = await exchange(app, await app.oidcJwt());
    expect(res.status).toBe(429);
    expect(res.headers.get("retry-after")).toBe("60");
    expect(lookup).not.toHaveBeenCalled();
    expect(app.calls.rateLimit).toEqual(["oidc.exchange"]);
  });

  it("is 503 when the request limit cannot be checked (fail-closed)", async () => {
    const { app } = await appWithPolicy({ rateLimit: "unavailable" });
    expect((await exchange(app, await app.oidcJwt())).status).toBe(503);
  });

  it("a package name that fails the publish name rules is 400", async () => {
    const { app } = await appWithPolicy();
    const res = await exchange(app, await app.oidcJwt(), "/-/npm/v1/oidc/token/exchange/package/@acme%2fUI");
    expect(res.status).toBe(400);
  });

  it("a method other than POST is 405", async () => {
    const { app } = await appWithPolicy();
    const res = await exchange(app, await app.oidcJwt(), EXCHANGE, "GET");
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("POST");
  });

  it("INV-4: success and failure both do not build package-data adapters", async () => {
    const { app } = await appWithPolicy();
    await exchange(app, await app.oidcJwt());
    await exchange(app, await app.oidcJwt({ runner_environment: "self-hosted" }));
    await exchange(app, "not-a-jwt");
    expect(app.calls.makeContext).toBe(0);
  });

  it("with a subpath REGISTRY_URL, the exchange path at the host root is outside the registry (ADR-07 §2)", async () => {
    const { app } = await appWithPolicy({ registryUrl: `${ORIGIN}/npm/` });
    const jwt = await app.oidcJwt();
    expect((await exchange(app, jwt)).status).toBe(404);
  });

  it("does not log the JWT or the issued token, and does log the rejection reason", async () => {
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

describe("real app wiring (app.ts)", () => {
  const realEnv: Env = { ...env, REGISTRY_URL: "" };

  it("reaches GitHub verification through the Rate Limiting binding, and a malformed JWT is 401", async () => {
    // The JWT header cannot be parsed, so it is rejected before fetching the remote JWKS (the test does not touch the network).
    const res = await handleRequest(
      new Request(`${ORIGIN}${EXCHANGE}`, { method: "POST", headers: { authorization: "Bearer a.b.c" } }),
      realEnv,
    );
    expect(res.status).toBe(401);
  });

  it("is 503 without the Rate Limiting binding", async () => {
    const { AUTH_RATE_LIMIT: _omit, ...withoutLimiter } = realEnv;
    const res = await handleRequest(new Request(`${ORIGIN}${EXCHANGE}`, { method: "POST" }), withoutLimiter as Env);
    expect(res.status).toBe(503);
  });
});

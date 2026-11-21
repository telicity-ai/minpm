import { env } from "cloudflare:workers";
import { createMemoryPorts, InMemoryAuthStore } from "@minpm/protocol-tests/memory";
import type { AuthDeps, RegistryDeps } from "@minpm/registry-core";
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import { type AccessConfig, createAccessVerifier } from "../../src/access.ts";
import { createHandler } from "../../src/app.ts";
import { createGitHubOidcVerifier, GITHUB_ACTIONS_ISSUER, npmAudience } from "../../src/oidc.ts";
import { routes } from "../../src/routes/index.ts";
import { type AuthFlowFactory, createApp } from "../../src/routing/define.ts";

/** Placeholder used by harnesses that must not reach auth endpoints (`createTestApp`, `createAuthApp`). Calling it fails the test. */
export const unusedAuthFlow: AuthFlowFactory = {
  deps: () => {
    throw new Error("this harness does not serve auth endpoints");
  },
  verifyAccess: () => {
    throw new Error("this harness does not serve auth endpoints");
  },
  verifyOidc: () => {
    throw new Error("this harness does not serve auth endpoints");
  },
  rateLimit: () => {
    throw new Error("this harness does not serve auth endpoints");
  },
};

const PEPPER = "test-pepper";
export const ACCESS: AccessConfig = { teamDomain: "acme.cloudflareaccess.com", audience: "a1".repeat(32) };
export const REDIRECT = "http://127.0.0.1:53682/";
export const ORIGIN = "https://registry.test";

interface FlowAppOptions {
  /** Omitted, `ACCESS`. Null means Access is not configured. */
  access?: AccessConfig | null;
  rateLimit?: "ok" | "limited" | "unavailable";
  /** `REGISTRY_URL`. Omitted, left empty so the request origin (`ORIGIN`) is used. */
  registryUrl?: string;
}

/**
 * An app that uses the real route table and gate, swapping in only the dependencies auth endpoints need (ADR-06 §6).
 * Access JWTs are signed with an RSA key the test creates and verified with a local JWKS of the same key (verification code is the real `createAccessVerifier`).
 * CI OIDC JWTs are also signed with a test key and verified with a local JWKS of the same key (verification code is the real `createGitHubOidcVerifier`).
 * Bearer authentication and the auth endpoints share one in-memory token store.
 * Counts `makeContext` (package-data adapter) calls to confirm auth endpoints do not call it.
 */
export async function createFlowApp(options: FlowAppOptions = {}) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "test-key", alg: "RS256" };
  const verify = createAccessVerifier(
    options.access === undefined ? ACCESS : options.access,
    createLocalJWKSet({ keys: [jwk] }),
  );
  const oidcKeys = await generateKeyPair("RS256");
  const oidcJwk = { ...(await exportJWK(oidcKeys.publicKey)), kid: "github-test-key", alg: "RS256" };
  const verifyOidc = createGitHubOidcVerifier(createLocalJWKSet({ keys: [oidcJwk] }));
  const store = new InMemoryAuthStore();
  const ports = createMemoryPorts();
  const registryDeps: RegistryDeps = { blobs: ports.blobs, metadata: ports.metadata };
  const authDeps: AuthDeps = { tokens: store, pepper: PEPPER };
  const calls = { makeContext: 0, rateLimit: [] as string[] };

  const handleRequest = createHandler(
    createApp(
      routes,
      () => authDeps,
      (bindings, request, principal) => {
        calls.makeContext += 1;
        return { request, env: bindings.env, deps: registryDeps, principal, registryUrl: bindings.registryUrl };
      },
      {
        deps: () => authDeps,
        verifyAccess: (_bindings, request) => verify(request),
        verifyOidc: (bindings, request) => verifyOidc(request, npmAudience(bindings.registryUrl)),
        rateLimit: async (_bindings, _request, route) => {
          calls.rateLimit.push(route);
          return options.rateLimit ?? "ok";
        },
      },
    ),
  );
  const testEnv: Env = { ...env, REGISTRY_URL: options.registryUrl ?? "" };

  return {
    store,
    calls,
    /** Imitates the JWT Access attaches. Overlays `claims`; `null` drops that claim. */
    async accessJwt(
      claims: Record<string, unknown> = {},
      options: { issuer?: string; audience?: string; expiresIn?: string | number; key?: CryptoKey } = {},
    ): Promise<string> {
      const payload: JWTPayload = { email: "dev@example.com", type: "app", ...claims };
      for (const [key, value] of Object.entries(payload)) {
        if (value === null) delete payload[key];
      }
      return new SignJWT(payload)
        .setProtectedHeader({ alg: "RS256", kid: "test-key" })
        .setIssuer(options.issuer ?? `https://${ACCESS.teamDomain}`)
        .setAudience(options.audience ?? ACCESS.audience)
        .setIssuedAt()
        .setExpirationTime(options.expiresIn ?? "5m")
        .sign(options.key ?? privateKey);
    },
    /**
     * Imitates the OIDC JWT GitHub Actions gives npm. Defaults are `acme/ui`'s `release.yml` and a GitHub-hosted runner.
     * Overlays `claims`; `null` drops that claim.
     */
    async oidcJwt(
      claims: Record<string, unknown> = {},
      options: { issuer?: string; audience?: string; expiresIn?: string | number; key?: CryptoKey } = {},
    ): Promise<string> {
      const payload: JWTPayload = {
        jti: crypto.randomUUID(),
        sub: "repo:acme/ui:environment:release",
        repository: "acme/ui",
        repository_owner: "acme",
        workflow_ref: "acme/ui/.github/workflows/release.yml@refs/heads/main",
        environment: "release",
        runner_environment: "github-hosted",
        ...claims,
      };
      for (const [key, value] of Object.entries(payload)) {
        if (value === null) delete payload[key];
      }
      return new SignJWT(payload)
        .setProtectedHeader({ alg: "RS256", kid: "github-test-key" })
        .setIssuer(options.issuer ?? GITHUB_ACTIONS_ISSUER)
        .setAudience(options.audience ?? npmAudience(new URL(ORIGIN)))
        .setIssuedAt()
        .setExpirationTime(options.expiresIn ?? "5m")
        .sign(options.key ?? oidcKeys.privateKey);
    },
    send(method: string, path: string, init: { headers?: Record<string, string>; body?: BodyInit } = {}) {
      return handleRequest(
        new Request(`${ORIGIN}${path}`, { method, headers: init.headers, ...(init.body ? { body: init.body } : {}) }),
        testEnv,
      );
    },
  };
}

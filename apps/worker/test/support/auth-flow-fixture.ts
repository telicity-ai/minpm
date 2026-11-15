import { env } from "cloudflare:workers";
import { createMemoryPorts, InMemoryAuthStore } from "@minpm/protocol-tests/memory";
import type { AuthDeps, RegistryDeps } from "@minpm/registry-core";
import { createLocalJWKSet, exportJWK, generateKeyPair, type JWTPayload, SignJWT } from "jose";
import { type AccessConfig, createAccessVerifier } from "../../src/access.ts";
import { createHandler } from "../../src/app.ts";
import { createGitHubOidcVerifier, GITHUB_ACTIONS_ISSUER, npmAudience } from "../../src/oidc.ts";
import { routes } from "../../src/routes/index.ts";
import { type AuthFlowFactory, createApp } from "../../src/routing/define.ts";

/** auth 엔드포인트에 닿으면 안 되는 하네스(`createTestApp`, `createAuthApp`)가 쓰는 자리 채움. 부르면 테스트가 실패한다. */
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
  /** 생략하면 `ACCESS`. null이면 Access 미설정. */
  access?: AccessConfig | null;
  rateLimit?: "ok" | "limited" | "unavailable";
  /** `REGISTRY_URL`. 생략하면 비워 두어 요청 origin(`ORIGIN`)을 쓴다. */
  registryUrl?: string;
}

/**
 * 실제 라우트 테이블과 게이트에 auth 엔드포인트용 의존만 바꿔 끼운 앱 (ADR-06 §6).
 * Access JWT는 테스트가 만든 RSA 키로 서명하고 같은 키의 로컬 JWKS로 검증한다(검증 코드는 실제 `createAccessVerifier`).
 * CI OIDC JWT도 테스트 키로 서명하고 같은 키의 로컬 JWKS로 검증한다(검증 코드는 실제 `createGitHubOidcVerifier`).
 * 토큰 저장소는 Bearer 인증과 auth 엔드포인트가 같은 in-memory 저장소를 쓴다.
 * `makeContext`(패키지 데이터 어댑터) 호출을 세어 auth 엔드포인트가 부르지 않는지 확인한다.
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
    /** Access가 붙여 주는 JWT를 흉내 낸다. `claims`로 덮어쓰고 `null`을 주면 그 클레임을 뺀다. */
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
     * GitHub Actions가 npm에 주는 OIDC JWT를 흉내 낸다. 기본값은 `acme/ui`의 `release.yml`, GitHub-hosted runner다.
     * `claims`로 덮어쓰고 `null`을 주면 그 클레임을 뺀다.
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

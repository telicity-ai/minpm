import { env } from "cloudflare:workers";
import { createMemoryPorts, InMemoryAuthStore } from "@minpm/protocol-tests/memory";
import { type AuthDeps, generateToken, type Principal, type RegistryDeps } from "@minpm/registry-core";
import { createHandler } from "../../src/app.ts";
import { routes as realRoutes } from "../../src/routes/index.ts";
import { createApp, type RouteDef } from "../../src/routing/define.ts";
import { unusedAuthFlow } from "./auth-flow-fixture.ts";

const PEPPER = "test-pepper";
const DEFAULT_NOW = new Date("2026-01-01T00:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

interface AuthAppOptions {
  /** 생략하면 실제 라우트 테이블. 핸들러 도달을 기록하려면 직접 만든 라우트를 넘긴다. */
  routes?: readonly RouteDef[];
  /** 인증 시계. 만료 경계 테스트에서 고정한다. */
  now?: Date;
  /** 인증에 쓸 저장소를 바꾼다(실패 주입). 생략하면 `issueToken()`이 쓰는 in-memory 저장소. */
  tokens?: AuthDeps["tokens"];
}

interface IssueTokenOptions {
  permission: "read" | "publish" | "admin";
  /** scope 단위 제한. 생략하면 제한 없음. */
  packageScopes?: string[];
  label?: string | null;
  expiresAt?: Date;
  revokedAt?: Date | null;
}

/**
 * 실제 인증(`authenticate`)과 권한 게이트를 거치는 앱. 토큰 저장소만 in-memory다.
 * `makeAuth`·`makeContext` 호출을 기록해 INV-4 순서(인증 전에는 패키지 데이터 어댑터를 만들지 않음)를 검사한다.
 */
export function createAuthApp(options: AuthAppOptions = {}) {
  const now = options.now ?? DEFAULT_NOW;
  const store = new InMemoryAuthStore();
  const ports = createMemoryPorts();
  const deps: RegistryDeps = { blobs: ports.blobs, metadata: ports.metadata };
  const contexts: (Principal | null)[] = [];
  const authCalls = { count: 0 };

  const handleRequest = createHandler(
    createApp(
      options.routes ?? realRoutes,
      (): AuthDeps => {
        authCalls.count += 1;
        return { tokens: options.tokens ?? store, pepper: PEPPER, now: () => now };
      },
      (bindings, request, principal) => {
        contexts.push(principal);
        return {
          request,
          env: bindings.env,
          deps,
          principal,
          registryUrl: bindings.registryUrl,
        };
      },
      unusedAuthFlow,
    ),
  );
  const testEnv: Env = { ...env, REGISTRY_URL: "" };

  return {
    now,
    store,
    contexts,
    authCalls,
    async issueToken(input: IssueTokenOptions) {
      const { token, publicId, tokenHash } = await generateToken(PEPPER);
      const record = {
        publicId,
        tokenHash,
        label: input.label === undefined ? "ci" : input.label,
        subject: "test",
        issuedVia: "cli" as const,
        permission: input.permission,
        grants: input.packageScopes ? { scopes: input.packageScopes, packages: [] } : null,
        createdAt: now,
        expiresAt: input.expiresAt ?? new Date(now.getTime() + 30 * DAY_MS),
        revokedAt: input.revokedAt ?? null,
      };
      await store.add(record);
      return { token, publicId, record };
    },
    send(
      method: string,
      path: string,
      init: { token?: string; headers?: Record<string, string>; body?: BodyInit } = {},
    ): Promise<Response> {
      const headers = new Headers(init.headers);
      if (init.token !== undefined) {
        headers.set("authorization", `Bearer ${init.token}`);
      }
      return handleRequest(
        new Request(`https://registry.test${path}`, { method, headers, ...(init.body ? { body: init.body } : {}) }),
        testEnv,
      );
    },
  };
}

import { env } from "cloudflare:workers";
import { createMemoryPorts } from "@minpm/protocol-tests/memory";
import {
  type AuthDeps,
  checkAccess,
  type PackageName,
  type Permission,
  type Principal,
  type RegistryDeps,
} from "@minpm/registry-core";
import { createHandler } from "../../src/app.ts";
import type { RequestContext } from "../../src/context.ts";
import { errorResponse } from "../../src/http.ts";
import { routes } from "../../src/routes/index.ts";
import { createApp, type RouteDef } from "../../src/routing/define.ts";
import { unusedAuthFlow } from "./auth-flow-fixture.ts";

/**
 * 라우트 단위 테스트용 공용 하네스. 어느 기능도 소유하지 않는 고정 파일이다 (docs/plan/m1.md).
 *
 * 실제 인증(`authenticate`)을 거치지 않는다. 대신 호출자가 넘긴 `Principal`을 그대로 쓰고,
 * 라우트가 선언한 권한·scope는 같은 정책 함수(`checkAccess`)로 검사해 403을 돌려준다.
 * 그래서 F3가 인증을 구현하거나 바꿔도 이 하네스와 이를 쓰는 라우트 테스트(F4 입력 검증, F6 조회)는 영향을 받지 않는다.
 * 인증 경로 자체(401, 토큰 해석, `makeContext` 호출 순서)는 `auth-gate.test.ts`·`security.auth.test.ts`의 몫이다.
 *
 * 패키지 데이터 포트는 in-memory 구현이다. 데이터는 `harness.deps`로 직접 심는다
 * (예: `deps.metadata.reserveVersion(...)`, `deps.blobs.putIfAbsent(...)`).
 */

export interface TestAppOptions {
  /** 인증을 통과한 호출자로 취급한다. `principal()`로 쉽게 만든다. */
  principal: Principal;
  /** 생략하면 새 in-memory 포트. 실패 주입 래퍼를 넣고 싶으면 직접 만들어 넘긴다. */
  deps?: RegistryDeps;
  /** 생략하면 실제 라우트 테이블(`routes/index.ts`). 핸들러 도달을 확인하는 테스트는 직접 만든 라우트를 넘긴다. */
  routes?: readonly RouteDef[];
}

export interface TestApp {
  deps: RegistryDeps;
  principal: Principal;
  /** 요청 origin(`https://registry.test`)을 레지스트리 주소로 쓰는 환경에서 요청 하나를 처리한다. */
  send(method: string, path: string, init?: Omit<RequestInit, "method">): Promise<Response>;
}

/** 테스트용 호출자. `packageScopes`를 주면 그 scope의 패키지로만 제한된다. */
export function principal(permission: Permission, packageScopes?: string[]): Principal {
  return {
    tokenId: `test-${permission}`,
    label: `test-${permission}`,
    scopes: { permission, ...(packageScopes ? { grants: { scopes: packageScopes, packages: [] } } : {}) },
  };
}

export function createTestApp(options: TestAppOptions): TestApp {
  const deps: RegistryDeps = options.deps ?? createInMemoryDeps();
  const defs = options.routes ?? routes;

  // 게이트의 인증 단계는 permission이 null인 라우트에서 건너뛴다. 권한 검사는 핸들러 앞에서 같은 정책 함수로 한다.
  const injected: readonly RouteDef[] = defs.map((def) => {
    const required = def.permission;
    if (required === null) {
      return def;
    }
    return {
      ...def,
      permission: null,
      handle: (ctx: RequestContext, pkg?: PackageName, param?: (key: string) => string) =>
        checkAccess(options.principal, required, pkg ?? null) === "ok"
          ? (
              def.handle as (
                c: RequestContext,
                p?: PackageName,
                q?: (key: string) => string,
              ) => Response | Promise<Response>
            )(ctx, pkg, param)
          : errorResponse(403, "forbidden"),
    } as RouteDef;
  });

  const handleRequest = createHandler(
    createApp(
      injected,
      (): AuthDeps => {
        throw new Error("test harness injects the principal and must not reach authentication");
      },
      (bindings, request) => ({
        request,
        env: bindings.env,
        deps,
        principal: options.principal,
        registryUrl: bindings.registryUrl,
      }),
      unusedAuthFlow,
    ),
  );
  const testEnv: Env = { ...env, REGISTRY_URL: "" };

  return {
    deps,
    principal: options.principal,
    send: (method, path, init) =>
      handleRequest(new Request(`https://registry.test${path}`, { ...init, method }), testEnv),
  };
}

function createInMemoryDeps(): RegistryDeps {
  const { blobs, metadata } = createMemoryPorts();
  return { blobs, metadata };
}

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
 * Shared harness for route-level tests. A fixed file that no feature owns (docs/plan/m1.md).
 *
 * It does not go through real authentication (`authenticate`). It uses the `Principal` the caller passed as-is,
 * and checks the permission and scope the route declared with the same policy function (`checkAccess`), returning 403.
 * So if F3 implements or changes authentication, this harness and the route tests that use it (F4 input validation, F6 reads) are unaffected.
 * The auth path itself (401, token parsing, `makeContext` call order) belongs to `auth-gate.test.ts` and `security.auth.test.ts`.
 *
 * Package-data ports are in-memory. Seed data directly through `harness.deps`
 * (for example `deps.metadata.reserveVersion(...)`, `deps.blobs.putIfAbsent(...)`).
 */

export interface TestAppOptions {
  /** Treated as a caller who passed authentication. Easy to build with `principal()`. */
  principal: Principal;
  /** Omitted, a new in-memory port. Pass your own to inject a failure wrapper. */
  deps?: RegistryDeps;
  /** Omitted, the real route table (`routes/index.ts`). Tests that check handler reach pass a route they built. */
  routes?: readonly RouteDef[];
}

export interface TestApp {
  deps: RegistryDeps;
  principal: Principal;
  /** Handles one request in an environment that uses the request origin (`https://registry.test`) as the registry URL. */
  send(method: string, path: string, init?: Omit<RequestInit, "method">): Promise<Response>;
}

/** A caller for tests. Passing `packageScopes` limits it to packages in those scopes. */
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

  // The gate's authentication step is skipped on routes whose permission is null. The permission check uses the same policy function in front of the handler.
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

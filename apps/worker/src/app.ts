import { accessConfigOf, createAccessVerifier } from "./access.ts";
import { createAuthDeps, createRegistryDeps } from "./deps.ts";
import { errorResponse } from "./http.ts";
import { createGitHubOidcVerifier, npmAudience } from "./oidc.ts";
import { resolveRegistryBase, stripBasePath } from "./registry-url.ts";
import { routes } from "./routes/index.ts";
import { type AuthFlowFactory, createApp, type RegistryApp } from "./routing/define.ts";
import { toRoutingPath } from "./routing/path.ts";

/**
 * 요청 하나를 처리하는 진입 함수를 만든다. 순서:
 * 레지스트리 주소 확인(500) → base 경로 제거(404) → 경로 정규화(400/404) → Hono 라우팅.
 * 라우트 선언과 처리 순서는 `routes/index.ts`, `routing/define.ts`를 본다.
 */
export function createHandler(app: RegistryApp) {
  return async function handleRequest(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const registry = resolveRegistryBase(env.REGISTRY_URL, url);
    if (!registry.ok) {
      // 설정 오류는 ping을 포함한 모든 라우트에서 드러나야 doctor가 감지할 수 있다.
      return errorResponse(500, `registry is misconfigured: ${registry.reason}`);
    }
    const path = stripBasePath(registry.base, url.pathname);
    if (path === null) {
      return errorResponse(404, "not found");
    }
    const routing = toRoutingPath(path);
    if (!routing.ok) {
      return errorResponse(routing.status, routing.reason);
    }
    return app.fetch(request, { env, registryUrl: registry.base, routingPath: routing.path });
  };
}

const verifyGitHubOidc = createGitHubOidcVerifier();

/** auth 엔드포인트의 Access·OIDC 검증과 요청 상한 (ADR-06 §6, ADR-07 §3). */
const authFlow: AuthFlowFactory = {
  deps: (bindings) => createAuthDeps(bindings.env),
  verifyAccess: (bindings, request) => createAccessVerifier(accessConfigOf(bindings.env))(request),
  verifyOidc: (bindings, request) => verifyGitHubOidc(request, npmAudience(bindings.registryUrl)),
  rateLimit: async (bindings, request, route) => {
    // 바인딩을 빠뜨린 배포에서는 타입과 달리 undefined일 수 있다.
    const limiter = bindings.env.AUTH_RATE_LIMIT as RateLimit | undefined;
    if (typeof limiter?.limit !== "function") {
      return "unavailable";
    }
    const client = request.headers.get("cf-connecting-ip") ?? "unknown";
    const { success } = await limiter.limit({ key: `${route}:${client}` });
    return success ? "ok" : "limited";
  },
};

export const handleRequest = createHandler(
  createApp(
    routes,
    (bindings) => createAuthDeps(bindings.env),
    (bindings, request, principal) => ({
      request,
      env: bindings.env,
      deps: createRegistryDeps(bindings.env),
      principal,
      registryUrl: bindings.registryUrl,
    }),
    authFlow,
  ),
);

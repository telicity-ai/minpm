import { accessConfigOf, createAccessVerifier } from "./access.ts";
import { createAuthDeps, createRegistryDeps } from "./deps.ts";
import { errorResponse } from "./http.ts";
import { createGitHubOidcVerifier, npmAudience } from "./oidc.ts";
import { resolveRegistryBase, stripBasePath } from "./registry-url.ts";
import { routes } from "./routes/index.ts";
import { type AuthFlowFactory, createApp, type RegistryApp } from "./routing/define.ts";
import { toRoutingPath } from "./routing/path.ts";

/**
 * Builds the function that handles one request. Order:
 * check the registry URL (500) → strip the base path (404) → normalize the path (400/404) → Hono routing.
 * Route declarations and processing order live in `routes/index.ts` and `routing/define.ts`.
 */
export function createHandler(app: RegistryApp) {
  return async function handleRequest(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const registry = resolveRegistryBase(env.REGISTRY_URL, url);
    if (!registry.ok) {
      // A config error must surface on every route, including ping, so doctor can detect it.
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

/** Access and OIDC verification, plus request limits, for auth endpoints (ADR-06 §6, ADR-07 §3). */
const authFlow: AuthFlowFactory = {
  deps: (bindings) => createAuthDeps(bindings.env),
  verifyAccess: (bindings, request) => createAccessVerifier(accessConfigOf(bindings.env))(request),
  verifyOidc: (bindings, request) => verifyGitHubOidc(request, npmAudience(bindings.registryUrl)),
  rateLimit: async (bindings, request, route) => {
    // A deploy that omitted the binding can be undefined here, unlike the type.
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

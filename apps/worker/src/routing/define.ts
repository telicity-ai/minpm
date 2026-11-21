import {
  type AuthDeps,
  authenticate,
  checkAccess,
  type GitHubOidcClaims,
  type PackageName,
  type Permission,
  type Principal,
  parsePackageName,
  RegistryError,
} from "@minpm/registry-core";
import { type Context, Hono } from "hono";
import type { AccessContext, AccessIdentity, FlowContext, OidcContext, RequestContext } from "../context.ts";
import { errorResponse, oidcExchangeError } from "../http.ts";

/** Values `app.fetch()` receives per request. In Hono they are read as `c.env`. */
interface RequestBindings {
  env: Env;
  /** Base for public URLs such as dist.tarball (`REGISTRY_URL`) */
  registryUrl: URL;
  /** Canonical path produced by `toRoutingPath()`. Hono selects the route from this path. */
  routingPath: string;
}

type AppEnv = { Bindings: RequestBindings };

export type RegistryApp = Hono<AppEnv>;

/**
 * Builds only the ports authentication needs (token store, pepper). Does not build package-data adapters (R2/D1 package tables) (INV-4).
 * Wiring concrete adapters belongs to the composition root (`deps.ts`), so it is received from outside.
 */
export type AuthFactory = (bindings: RequestBindings) => AuthDeps;

/**
 * Called only after authentication and the permission check succeed. principal is null on `permission: null` routes.
 * Package-data adapters are created here for the first time.
 */
export type ContextFactory = (
  bindings: RequestBindings,
  request: Request,
  principal: Principal | null,
) => RequestContext;

/**
 * Used by routes that declare `auth` (ADR-06 §6). Does not carry package-data adapters.
 * Concrete implementations (Access JWKS, the Rate Limiting binding) are wired in `app.ts` and passed in.
 */
export interface AuthFlowFactory {
  /** Auth-state port (token issuance, one-time codes). */
  deps(bindings: RequestBindings): AuthDeps;
  /** Verifies the Access JWT. Null if verification fails or config is missing. */
  verifyAccess(bindings: RequestBindings, request: Request): Promise<AccessIdentity | null>;
  /** Verifies the CI OIDC JWT (`Authorization: Bearer`) (ADR-07 §3). Null if verification fails. */
  verifyOidc(bindings: RequestBindings, request: Request): Promise<GitHubOidcClaims | null>;
  /** Request limit for `auth: "flow"` routes. `unavailable` means the limit cannot be checked (no binding). */
  rateLimit(bindings: RequestBindings, request: Request, route: string): Promise<"ok" | "limited" | "unavailable">;
}

type Reply = Response | Promise<Response>;

interface RouteBase {
  /** Identifier for tests and logs */
  name: string;
  method: "GET" | "PUT" | "DELETE" | "POST";
  /** Hono path pattern. The package name is one `:name` segment (`toRoutingPath()` canonicalizes it). */
  path: string;
  /** When true, HEAD is also accepted. Otherwise HEAD is 405. */
  head?: boolean;
  /**
   * Required declaration. null allows the route without authentication.
   * INV-4: a route that does not declare a permission does not compile, and if it is not null the route is closed before touching R2/D1, before authentication.
   */
  permission: Permission | null;
}

/**
 * Auth endpoints accepted without authentication (ADR-06 §6). Declared together with `permission: null`. The handler
 * receives a context that holds only the auth-state port, not `RequestContext`. The gate does not build package-data adapters (`makeContext`) for these routes.
 *
 * - `flow`: accepted without a token. The request limit (rate limit) is checked first. Example: `POST /-/auth/token`
 * - `access`: must pass Cloudflare Access JWT verification (403 on failure). Example: `/-/web/authorize`
 * - `oidc`: must pass, in order, the request limit, the package name (new-package rules), and CI OIDC JWT verification (401 if the JWT fails).
 *   Example: `POST /-/npm/v1/oidc/token/exchange/package/{name}` (ADR-07)
 */
interface AuthRouteBase extends Omit<RouteBase, "permission"> {
  permission: null;
  package: null;
}

interface OidcRouteBase extends Omit<RouteBase, "permission"> {
  permission: null;
  /** Package being exchanged. A publish token is issued, so the name is validated with the new-package rules. */
  package: "publish";
}

/** Validates `:name` as a package name and passes it to the handler. Publish uses the new-name rules; reads use the existing rules. */
export type RouteDef =
  | (RouteBase & { auth?: undefined; package: null; handle: (ctx: RequestContext) => Reply })
  | (RouteBase & {
      auth?: undefined;
      package: "read" | "publish";
      handle: (ctx: RequestContext, pkg: PackageName, param: (key: string) => string) => Reply;
    })
  | (AuthRouteBase & { auth: "flow"; handle: (ctx: FlowContext) => Reply })
  | (AuthRouteBase & { auth: "access"; handle: (ctx: AccessContext) => Reply })
  | (OidcRouteBase & { auth: "oidc"; handle: (ctx: OidcContext) => Reply });

/**
 * Builds a Hono app from route declarations. This is the controller layer.
 *
 * A request with the wrong method is 405 (with Allow) if another route shares the path, otherwise 404.
 * Processing order is method → name validation (400) → authentication (401, reads only AuthStore) → permission and scope (403)
 * → create RequestContext (package-data adapters) → handler (INV-4).
 */
export function createApp(
  defs: readonly RouteDef[],
  makeAuth: AuthFactory,
  makeContext: ContextFactory,
  flow: AuthFlowFactory,
): RegistryApp {
  const app = new Hono<AppEnv>({ getPath: (_request, options) => options?.env?.routingPath ?? "/" });

  const allowByPath = new Map<string, string[]>();
  for (const def of defs) {
    const allow = allowByPath.get(def.path) ?? [];
    allow.push(def.method, ...(def.head ? ["HEAD"] : []));
    allowByPath.set(def.path, allow);
  }

  for (const def of defs) {
    const allow = allowByPath.get(def.path) ?? [];
    app.on(def.method, def.path, (c) =>
      def.auth === undefined
        ? serve(def, allow, c, makeAuth, makeContext)
        : def.auth === "oidc"
          ? serveOidc(def, allow, c, flow)
          : serveAuthFlow(def, allow, c, flow),
    );
  }
  // Methods not handled by the routes above
  for (const [path, allow] of allowByPath) {
    app.all(path, () => methodNotAllowed(allow));
  }

  app.notFound(() => errorResponse(404, "not found"));
  app.onError((error) => {
    // Request headers (Authorization and others) are not logged (§6.1).
    console.error("unhandled error", { error });
    return errorResponse(500, "internal error");
  });
  return app;
}

async function serve(
  def: Extract<RouteDef, { auth?: undefined }>,
  allow: readonly string[],
  c: Context<AppEnv>,
  makeAuth: AuthFactory,
  makeContext: ContextFactory,
): Promise<Response> {
  const request = c.req.raw;
  // Hono sends HEAD to the GET route, so only routes that declare HEAD are allowed through.
  if (request.method === "HEAD" && def.head !== true) {
    return methodNotAllowed(allow);
  }

  let pkg: PackageName | null = null;
  if (def.package !== null) {
    const rawName = param(c, "name");
    const parsed = parsePackageName(rawName, def.package);
    if (!parsed.ok) {
      return errorResponse(400, `invalid package name "${rawName}": ${parsed.errors.join("; ")}`);
    }
    pkg = parsed.value;
  }

  try {
    let principal: Principal | null = null;
    if (def.permission !== null) {
      // INV-4: package data (R2, D1 package tables) is not touched until token verification succeeds.
      // Authentication reads only AuthStore. Failure reasons (missing header, format, unknown id, hash, expiry, revocation) are not distinguished (ADR-06 §2).
      // If authenticate throws, for example on a store error, the catch below closes with 500 (fail-closed).
      const auth = await authenticate(makeAuth(c.env), request.headers.get("authorization"));
      if (!auth.ok) {
        return errorResponse(401, "unauthorized", { "www-authenticate": 'Bearer realm="minpm"' });
      }
      if (checkAccess(auth.principal, def.permission, pkg) !== "ok") {
        return errorResponse(403, "forbidden");
      }
      principal = auth.principal;
    }
    const ctx = makeContext(c.env, request, principal);
    return await (def.package === null ? def.handle(ctx) : def.handle(ctx, pkg as PackageName, (key) => param(c, key)));
  } catch (error) {
    if (error instanceof RegistryError) {
      return errorResponse(error.status, error.message);
    }
    // Request headers (Authorization and others) are not logged (§6.1).
    console.error("unhandled error", { route: def.name, error });
    return errorResponse(500, "internal error");
  }
}

/**
 * Auth endpoints (ADR-06 §6). Processing order is method → (`flow`) request limit 429/503 · (`access`) Access JWT 403
 * → a context that holds only the auth-state port → handler. Package-data adapters (`makeContext`) are not called.
 */
async function serveAuthFlow(
  def: Extract<RouteDef, { auth: "flow" | "access" }>,
  allow: readonly string[],
  c: Context<AppEnv>,
  flow: AuthFlowFactory,
): Promise<Response> {
  const request = c.req.raw;
  if (request.method === "HEAD" && def.head !== true) {
    return methodNotAllowed(allow);
  }
  try {
    const base = { request, registryUrl: c.env.registryUrl };
    if (def.auth === "flow") {
      const limit = await flow.rateLimit(c.env, request, def.name);
      if (limit === "unavailable") {
        // If the limit cannot be checked, do not open the route (fail-closed).
        return errorResponse(503, "rate limit is not configured");
      }
      if (limit === "limited") {
        return errorResponse(429, "too many requests", { "retry-after": "60" });
      }
      return await def.handle({ ...base, auth: flow.deps(c.env) });
    }
    // Auth state is not looked up until the Access JWT is verified.
    const identity = await flow.verifyAccess(c.env, request);
    if (identity === null) {
      return errorResponse(403, "forbidden");
    }
    return await def.handle({ ...base, auth: flow.deps(c.env), identity });
  } catch (error) {
    if (error instanceof RegistryError) {
      return errorResponse(error.status, error.message);
    }
    // The request body (code, code_verifier) and headers (Access JWT) are not logged (ADR-06 §8).
    console.error("unhandled error", { route: def.name, error });
    return errorResponse(500, "internal error");
  }
}

/**
 * CI OIDC exchange (ADR-07 §1, §7). Processing order is method → request limit 429/503 → package name 400 → OIDC JWT 401
 * → a context that holds only the auth-state port → handler. Auth state (trust policy, jti) is not looked up until the JWT signature is verified.
 * Package-data adapters (`makeContext`) are not called.
 */
async function serveOidc(
  def: Extract<RouteDef, { auth: "oidc" }>,
  allow: readonly string[],
  c: Context<AppEnv>,
  flow: AuthFlowFactory,
): Promise<Response> {
  const request = c.req.raw;
  if (request.method === "HEAD" && def.head !== true) {
    return methodNotAllowed(allow);
  }
  try {
    const limit = await flow.rateLimit(c.env, request, def.name);
    if (limit === "unavailable") {
      return oidcExchangeError(503);
    }
    if (limit === "limited") {
      return oidcExchangeError(429, { "retry-after": "60" });
    }
    const rawName = param(c, "name");
    const parsed = parsePackageName(rawName, def.package);
    if (!parsed.ok) {
      return errorResponse(400, `invalid package name "${rawName}": ${parsed.errors.join("; ")}`);
    }
    const claims = await flow.verifyOidc(c.env, request);
    if (claims === null) {
      // This is before signature verification, so claims are not logged (ADR-07 §9).
      console.warn("oidc exchange rejected", { route: def.name, stage: "jwt" });
      return oidcExchangeError(401);
    }
    return await def.handle({
      request,
      registryUrl: c.env.registryUrl,
      auth: flow.deps(c.env),
      pkg: parsed.value,
      claims,
    });
  } catch (error) {
    if (error instanceof RegistryError) {
      return errorResponse(error.status, error.message);
    }
    // The Authorization header (OIDC JWT) and the issued token are not logged (ADR-06 §8).
    console.error("unhandled error", { route: def.name, error });
    return oidcExchangeError(500);
  }
}

function param(c: Context<AppEnv>, key: string): string {
  const value = c.req.param(key);
  if (value === undefined) {
    // Unreachable: only parameters declared on the route pattern are read.
    throw new Error(`route parameter "${key}" is missing`);
  }
  return value;
}

function methodNotAllowed(allow: readonly string[]): Response {
  return errorResponse(405, "method not allowed", { allow: allow.join(", ") });
}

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

/** `app.fetch()`가 요청마다 받는 값. Hono에서는 `c.env`로 읽는다. */
interface RequestBindings {
  env: Env;
  /** dist.tarball 등 공개 URL의 기준 (`REGISTRY_URL`) */
  registryUrl: URL;
  /** `toRoutingPath()`가 만든 정규 경로. Hono는 이 경로로 라우트를 고른다. */
  routingPath: string;
}

type AppEnv = { Bindings: RequestBindings };

export type RegistryApp = Hono<AppEnv>;

/**
 * 인증에 필요한 포트(토큰 저장소, pepper)만 만든다. 패키지 데이터 어댑터(R2/D1 패키지 테이블)는 만들지 않는다 (INV-4).
 * 구체 어댑터 조립은 composition root(`deps.ts`)의 몫이라 밖에서 받는다.
 */
export type AuthFactory = (bindings: RequestBindings) => AuthDeps;

/**
 * 인증과 권한 검사를 통과한 뒤에만 호출한다. principal은 `permission: null` 라우트에서 null이다.
 * 패키지 데이터 어댑터는 여기서 처음 만든다.
 */
export type ContextFactory = (
  bindings: RequestBindings,
  request: Request,
  principal: Principal | null,
) => RequestContext;

/**
 * `auth`를 선언한 라우트(ADR-06 §6)가 쓰는 것. 패키지 데이터 어댑터는 담지 않는다.
 * 구체 구현(Access JWKS, Rate Limiting 바인딩)은 `app.ts`가 조립해 넘긴다.
 */
export interface AuthFlowFactory {
  /** auth 상태 포트(토큰 발급, 일회용 code). */
  deps(bindings: RequestBindings): AuthDeps;
  /** Access JWT 검증. 통과하지 못하거나 설정이 없으면 null이다. */
  verifyAccess(bindings: RequestBindings, request: Request): Promise<AccessIdentity | null>;
  /** CI OIDC JWT(`Authorization: Bearer`) 검증 (ADR-07 §3). 통과하지 못하면 null이다. */
  verifyOidc(bindings: RequestBindings, request: Request): Promise<GitHubOidcClaims | null>;
  /** `auth: "flow"` 라우트의 요청 상한. `unavailable`은 상한을 확인할 수 없다는 뜻이다(바인딩 없음). */
  rateLimit(bindings: RequestBindings, request: Request, route: string): Promise<"ok" | "limited" | "unavailable">;
}

type Reply = Response | Promise<Response>;

interface RouteBase {
  /** 테스트와 로그용 식별자 */
  name: string;
  method: "GET" | "PUT" | "DELETE" | "POST";
  /** Hono 경로 패턴. 패키지 이름은 `:name` 한 세그먼트다 (`toRoutingPath()`가 정규화한다). */
  path: string;
  /** true면 HEAD도 받는다. 아니면 HEAD는 405다. */
  head?: boolean;
  /**
   * 필수 선언. null이면 인증 없이 허용한다.
   * INV-4: 권한을 선언하지 않은 라우트는 컴파일되지 않고, null이 아니면 인증 전에는 R2/D1에 닿기 전에 닫힌다.
   */
  permission: Permission | null;
}

/**
 * 인증 없이 받는 auth 엔드포인트 (ADR-06 §6). `permission: null`과 함께 선언하고, 핸들러는 `RequestContext` 대신
 * auth 상태 포트만 담은 context를 받는다. 게이트는 이 라우트에서 패키지 데이터 어댑터(`makeContext`)를 만들지 않는다.
 *
 * - `flow`: 토큰 없이 받는다. 요청 상한(rate limit)을 먼저 확인한다. 예: `POST /-/auth/token`
 * - `access`: Cloudflare Access JWT 검증을 통과해야 한다(실패하면 403). 예: `/-/web/authorize`
 * - `oidc`: 요청 상한, 패키지 이름(신규 규칙), CI OIDC JWT 검증을 차례로 통과해야 한다(JWT 실패는 401).
 *   예: `POST /-/npm/v1/oidc/token/exchange/package/{name}` (ADR-07)
 */
interface AuthRouteBase extends Omit<RouteBase, "permission"> {
  permission: null;
  package: null;
}

interface OidcRouteBase extends Omit<RouteBase, "permission"> {
  permission: null;
  /** 교환 대상 패키지. 게시용 토큰을 주므로 신규 패키지 이름 규칙으로 검증한다. */
  package: "publish";
}

/** `:name`을 패키지 이름으로 검증해 핸들러에 넘긴다. 게시는 신규 이름 규칙, 조회는 기존 규칙. */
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
 * 라우트 선언으로 Hono 앱을 만든다. 컨트롤러 계층이다.
 *
 * 메서드가 맞지 않는 요청은 같은 경로의 다른 라우트가 있으면 405(Allow 포함), 없으면 404다.
 * 처리 순서는 메서드 → 이름 검증(400) → 인증(401, AuthStore만 읽음) → 권한·scope(403)
 * → RequestContext 생성(패키지 데이터 어댑터) → 핸들러다 (INV-4).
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
  // 위 라우트에서 처리되지 않은 메서드
  for (const [path, allow] of allowByPath) {
    app.all(path, () => methodNotAllowed(allow));
  }

  app.notFound(() => errorResponse(404, "not found"));
  app.onError((error) => {
    // 요청 헤더(Authorization 등)는 로그에 남기지 않는다 (§6.1).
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
  // Hono는 HEAD를 GET 라우트로 보내므로 HEAD를 선언한 라우트만 통과시킨다.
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
      // INV-4: 토큰 검증을 통과하기 전에는 패키지 데이터(R2, D1 패키지 테이블)에 닿지 않는다.
      // 인증은 AuthStore만 읽는다. 실패 이유(헤더 없음, 형식, 모르는 id, 해시, 만료, 회수)는 구분하지 않는다 (ADR-06 §2).
      // 저장소 오류 등으로 authenticate가 던지면 아래 catch에서 500으로 닫힌다 (fail-closed).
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
    // 요청 헤더(Authorization 등)는 로그에 남기지 않는다 (§6.1).
    console.error("unhandled error", { route: def.name, error });
    return errorResponse(500, "internal error");
  }
}

/**
 * auth 엔드포인트 (ADR-06 §6). 처리 순서는 메서드 → (`flow`) 요청 상한 429/503 · (`access`) Access JWT 403
 * → auth 상태 포트만 담은 context → 핸들러다. 패키지 데이터 어댑터(`makeContext`)는 부르지 않는다.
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
        // 상한을 확인할 수 없으면 열지 않는다 (fail-closed).
        return errorResponse(503, "rate limit is not configured");
      }
      if (limit === "limited") {
        return errorResponse(429, "too many requests", { "retry-after": "60" });
      }
      return await def.handle({ ...base, auth: flow.deps(c.env) });
    }
    // Access JWT를 검증하기 전에는 auth 상태도 조회하지 않는다.
    const identity = await flow.verifyAccess(c.env, request);
    if (identity === null) {
      return errorResponse(403, "forbidden");
    }
    return await def.handle({ ...base, auth: flow.deps(c.env), identity });
  } catch (error) {
    if (error instanceof RegistryError) {
      return errorResponse(error.status, error.message);
    }
    // 요청 본문(code, code_verifier)과 헤더(Access JWT)는 로그에 남기지 않는다 (ADR-06 §8).
    console.error("unhandled error", { route: def.name, error });
    return errorResponse(500, "internal error");
  }
}

/**
 * CI OIDC 교환 (ADR-07 §1, §7). 처리 순서는 메서드 → 요청 상한 429/503 → 패키지 이름 400 → OIDC JWT 401
 * → auth 상태 포트만 담은 context → 핸들러다. JWT 서명을 검증하기 전에는 auth 상태(신뢰 정책, jti)도 조회하지 않는다.
 * 패키지 데이터 어댑터(`makeContext`)는 부르지 않는다.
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
      // 서명 검증 전이므로 클레임은 남기지 않는다 (ADR-07 §9).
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
    // Authorization 헤더(OIDC JWT)와 발급한 토큰은 로그에 남기지 않는다 (ADR-06 §8).
    console.error("unhandled error", { route: def.name, error });
    return oidcExchangeError(500);
  }
}

function param(c: Context<AppEnv>, key: string): string {
  const value = c.req.param(key);
  if (value === undefined) {
    // 라우트 패턴에 선언한 파라미터만 읽으므로 도달하지 않는다.
    throw new Error(`route parameter "${key}" is missing`);
  }
  return value;
}

function methodNotAllowed(allow: readonly string[]): Response {
  return errorResponse(405, "method not allowed", { allow: allow.join(", ") });
}

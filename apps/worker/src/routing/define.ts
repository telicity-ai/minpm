import {
  type AuthDeps,
  authenticate,
  checkAccess,
  type PackageName,
  type Permission,
  type Principal,
  parsePackageName,
  RegistryError,
} from "@minpm/registry-core";
import { type Context, Hono } from "hono";
import type { RequestContext } from "../context.ts";
import { errorResponse } from "../http.ts";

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

type Reply = Response | Promise<Response>;

interface RouteBase {
  /** 테스트와 로그용 식별자 */
  name: string;
  method: "GET" | "PUT" | "DELETE";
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

/** `:name`을 패키지 이름으로 검증해 핸들러에 넘긴다. 게시는 신규 이름 규칙, 조회는 기존 규칙. */
export type RouteDef =
  | (RouteBase & { package: null; handle: (ctx: RequestContext) => Reply })
  | (RouteBase & {
      package: "read" | "publish";
      handle: (ctx: RequestContext, pkg: PackageName, param: (key: string) => string) => Reply;
    });

/**
 * 라우트 선언으로 Hono 앱을 만든다. 컨트롤러 계층이다.
 *
 * 메서드가 맞지 않는 요청은 같은 경로의 다른 라우트가 있으면 405(Allow 포함), 없으면 404다.
 * 처리 순서는 메서드 → 이름 검증(400) → 인증(401, AuthStore만 읽음) → 권한·scope(403)
 * → RequestContext 생성(패키지 데이터 어댑터) → 핸들러다 (INV-4).
 */
export function createApp(defs: readonly RouteDef[], makeAuth: AuthFactory, makeContext: ContextFactory): RegistryApp {
  const app = new Hono<AppEnv>({ getPath: (_request, options) => options?.env?.routingPath ?? "/" });

  const allowByPath = new Map<string, string[]>();
  for (const def of defs) {
    const allow = allowByPath.get(def.path) ?? [];
    allow.push(def.method, ...(def.head ? ["HEAD"] : []));
    allowByPath.set(def.path, allow);
  }

  for (const def of defs) {
    const allow = allowByPath.get(def.path) ?? [];
    app.on(def.method, def.path, (c) => serve(def, allow, c, makeAuth, makeContext));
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
  def: RouteDef,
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

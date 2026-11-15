import { env } from "cloudflare:workers";
import type { AuthDeps, PackageName } from "@minpm/registry-core";
import { createHandler } from "../../src/app.ts";
import type { RequestContext } from "../../src/context.ts";
import { jsonResponse } from "../../src/http.ts";
import { routes } from "../../src/routes/index.ts";
import { type AuthFlowFactory, createApp, type RouteDef } from "../../src/routing/define.ts";

/**
 * 실제 라우트 선언(`routes/index.ts`)에서 핸들러만 "어떤 라우트가 어떤 입력으로 선택됐는지" 돌려주는 프로브로 바꾼 앱.
 * 경로 정규화, Hono 라우팅, 405, 이름 검증은 프로덕션과 같은 코드를 지난다. 인증 게이트만 열어 둔다.
 */
const probeRoutes: readonly RouteDef[] = routes.map((def) => {
  const keys = [...def.path.matchAll(/:(\w+)/g)].map((match) => match[1] as string).filter((key) => key !== "name");
  return {
    ...def,
    // auth 엔드포인트도 게이트(Access 검증, rate limit)를 열고 라우팅만 본다.
    auth: undefined,
    permission: null,
    handle: (_ctx: RequestContext, pkg?: PackageName, param?: (key: string) => string) =>
      jsonResponse({
        name: def.name,
        ...(pkg ? { pkg } : {}),
        ...Object.fromEntries(keys.map((key) => [key, param?.(key)])),
      }),
  } as RouteDef;
});

const handleRequest = createHandler(
  createApp(
    probeRoutes,
    () => ({}) as AuthDeps,
    () => ({}) as RequestContext,
    {} as AuthFlowFactory,
  ),
);

/** 요청 origin을 레지스트리 주소로 쓰는 환경 */
const originEnv: Env = { ...env, REGISTRY_URL: "" };

export function send(method: string, path: string): Promise<Response> {
  return handleRequest(new Request(`https://registry.test${path}`, { method }), originEnv);
}

export type Outcome =
  | { kind: "route"; route: Record<string, unknown> }
  | { kind: "not-found" }
  | { kind: "method-not-allowed"; allow: string[] }
  | { kind: "bad-request"; reason: string };

/** 프로브 앱이 이 요청에서 무엇을 골랐는지. HEAD는 본문이 없어서 읽을 수 없으니 `send()`의 상태 코드로 본다. */
export async function probe(method: string, path: string): Promise<Outcome> {
  const res = await send(method, path);
  // HEAD 응답은 본문이 없다.
  const text = await res.text();
  const body = (text ? JSON.parse(text) : {}) as Record<string, unknown>;
  switch (res.status) {
    case 200:
      return { kind: "route", route: body };
    case 400:
      return { kind: "bad-request", reason: String(body.error) };
    case 404:
      return { kind: "not-found" };
    case 405:
      return { kind: "method-not-allowed", allow: (res.headers.get("allow") ?? "").split(", ") };
    default:
      throw new Error(`unexpected status ${res.status} for ${method} ${path}: ${JSON.stringify(body)}`);
  }
}

import { env } from "cloudflare:workers";
import type { AuthDeps, PackageName } from "@minpm/registry-core";
import { createHandler } from "../../src/app.ts";
import type { RequestContext } from "../../src/context.ts";
import { jsonResponse } from "../../src/http.ts";
import { routes } from "../../src/routes/index.ts";
import { type AuthFlowFactory, createApp, type RouteDef } from "../../src/routing/define.ts";

/**
 * An app that keeps the real route declarations (`routes/index.ts`) but replaces only the handlers with a probe that reports which route was selected with which input.
 * Path normalization, Hono routing, 405, and name validation go through the same code as production. Only the auth gate is left open.
 */
const probeRoutes: readonly RouteDef[] = routes.map((def) => {
  const keys = [...def.path.matchAll(/:(\w+)/g)].map((match) => match[1] as string).filter((key) => key !== "name");
  return {
    ...def,
    // Auth endpoints also have their gate (Access verification, rate limit) opened; only routing is observed.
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

/** Environment that uses the request origin as the registry URL */
const originEnv: Env = { ...env, REGISTRY_URL: "" };

export function send(method: string, path: string): Promise<Response> {
  return handleRequest(new Request(`https://registry.test${path}`, { method }), originEnv);
}

export type Outcome =
  | { kind: "route"; route: Record<string, unknown> }
  | { kind: "not-found" }
  | { kind: "method-not-allowed"; allow: string[] }
  | { kind: "bad-request"; reason: string };

/** What the probe app selected for this request. HEAD has no body to read, so look at the status from `send()`. */
export async function probe(method: string, path: string): Promise<Outcome> {
  const res = await send(method, path);
  // A HEAD response has no body.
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

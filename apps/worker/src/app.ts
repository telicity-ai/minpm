import { RegistryError } from "@minpm/registry-core";
import type { RequestContext } from "./context.ts";
import { createRegistryDeps } from "./deps.ts";
import { errorResponse } from "./http.ts";
import { resolveRegistryBase, stripBasePath } from "./registry-url.ts";
import { matchRoute, ROUTE_PERMISSIONS, type Route } from "./router.ts";
import { deleteDistTag, getDistTags, putDistTag } from "./routes/dist-tags.ts";
import { packument, versionManifest } from "./routes/packument.ts";
import { ping } from "./routes/ping.ts";
import { publishPackage } from "./routes/publish.ts";
import { tarball } from "./routes/tarball.ts";
import { whoami } from "./routes/whoami.ts";

export async function handleRequest(request: Request, env: Env): Promise<Response> {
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

  const match = matchRoute(request.method, path);
  switch (match.kind) {
    case "not-found":
      return errorResponse(404, "not found");
    case "method-not-allowed":
      return errorResponse(405, "method not allowed", { allow: match.allow.join(", ") });
    case "bad-request":
      return errorResponse(400, match.reason);
  }

  const { route } = match;
  if (ROUTE_PERMISSIONS[route.name] !== null) {
    // INV-4: 토큰 검증을 통과하기 전에는 R2/D1을 조회하지 않는다.
    // TODO(M1): Bearer 토큰 검증 (§6.1). 그 전까지 보호 라우트는 모두 닫아 둔다.
    return errorResponse(501, "authentication is not implemented yet");
  }

  const ctx: RequestContext = {
    request,
    env,
    deps: createRegistryDeps(env),
    registryUrl: registry.base,
  };
  try {
    return await dispatch(route, ctx);
  } catch (error) {
    if (error instanceof RegistryError) {
      return errorResponse(error.status, error.message);
    }
    // 요청 헤더(Authorization 등)는 로그에 남기지 않는다 (§6.1).
    console.error("unhandled error", { route: route.name, error });
    return errorResponse(500, "internal error");
  }
}

function dispatch(route: Route, ctx: RequestContext): Response | Promise<Response> {
  switch (route.name) {
    case "ping":
      return ping();
    case "whoami":
      return whoami(ctx);
    case "packument":
      return packument(ctx, route.pkg);
    case "version":
      return versionManifest(ctx, route.pkg, route.version);
    case "tarball":
      return tarball(ctx, route.pkg, route.filename);
    case "publish":
      return publishPackage(ctx, route.pkg);
    case "distTags.list":
      return getDistTags(ctx, route.pkg);
    case "distTags.set":
      return putDistTag(ctx, route.pkg, route.tag);
    case "distTags.remove":
      return deleteDistTag(ctx, route.pkg, route.tag);
  }
}

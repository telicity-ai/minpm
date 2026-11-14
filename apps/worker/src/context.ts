import type { Principal, RegistryDeps } from "@minpm/registry-core";

export interface RequestContext {
  request: Request;
  env: Env;
  /** 인증을 통과한 뒤에만 만들어진다 (INV-4). */
  deps: RegistryDeps;
  /** 인증된 호출자. `permission: null`(공개) 라우트에서는 null이다. */
  principal: Principal | null;
  /** dist.tarball 등 공개 URL의 기준. REGISTRY_URL, 없으면 요청 origin. pathname은 `/`로 끝난다. */
  registryUrl: URL;
}

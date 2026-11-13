import type { RegistryDeps } from "@minpm/registry-core";

export interface RequestContext {
  request: Request;
  env: Env;
  deps: RegistryDeps;
  /** dist.tarball 등 공개 URL의 기준. REGISTRY_URL, 없으면 요청 origin. pathname은 `/`로 끝난다. */
  registryUrl: URL;
}

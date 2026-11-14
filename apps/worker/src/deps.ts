import { D1AuthStore, D1MetadataStore } from "@minpm/metadata-d1";
import type { AuthDeps, RegistryDeps } from "@minpm/registry-core";
import { R2BindingBlobStore } from "@minpm/storage-r2";

/**
 * 구체 저장소 어댑터를 조립하는 유일한 지점 (§2.3).
 * 인증용(`createAuthDeps`)과 패키지 데이터용(`createRegistryDeps`)을 나눈 것은 INV-4의 경계다.
 * 인증 단계는 토큰 저장소만 만들고, 패키지 데이터 어댑터는 인증을 통과한 뒤에만 만든다.
 */
export function createAuthDeps(env: Env): AuthDeps {
  return {
    tokens: new D1AuthStore(env.DB),
    pepper: env.TOKEN_PEPPER,
  };
}

export function createRegistryDeps(env: Env): RegistryDeps {
  return {
    blobs: new R2BindingBlobStore(env.BLOBS),
    metadata: new D1MetadataStore(env.DB),
  };
}

import { D1MetadataStore } from "@minpm/metadata-d1";
import type { RegistryDeps } from "@minpm/registry-core";
import { R2BindingBlobStore } from "@minpm/storage-r2";

/** 구체 저장소 어댑터를 조립하는 유일한 지점 (§2.3). */
export function createRegistryDeps(env: Env): RegistryDeps {
  return {
    blobs: new R2BindingBlobStore(env.BLOBS),
    metadata: new D1MetadataStore(env.DB),
  };
}

import type { BlobStore, MetadataStore } from "@minpm/storage-ports";

/** registry-core가 의존하는 저장소 포트. 구체 어댑터는 apps/worker에서 조립한다. */
export interface RegistryDeps {
  blobs: BlobStore;
  metadata: MetadataStore;
}

import { InMemoryAuthStore } from "./in-memory-auth-store.ts";
import { InMemoryBlobStore } from "./in-memory-blob-store.ts";
import { InMemoryMetadataStore } from "./in-memory-metadata-store.ts";

/**
 * in-memory 포트 인스턴스 묶음. 키 이름이 registry-core의 `RegistryDeps`(blobs, metadata)와 `AuthDeps`(tokens)와 같아
 * 구조적으로 호환된다. 이 폴더는 포트만 import해야 하므로 두 타입을 직접 가져오지 않고, 호출하는 쪽이 `now`·`pepper`를 더해 쓴다.
 *
 *   const ports = createMemoryPorts();
 *   const deps: RegistryDeps = { blobs: ports.blobs, metadata: ports.metadata, now };
 *   const auth: AuthDeps = { tokens: ports.tokens, pepper: "test-pepper" };
 *
 * 실패 주입이 필요하면 `ports.blobs`/`ports.metadata`를 같은 인터페이스를 구현하는 래퍼로 감싸 `deps`에 넣는다.
 */
export interface MemoryPorts {
  blobs: InMemoryBlobStore;
  metadata: InMemoryMetadataStore;
  tokens: InMemoryAuthStore;
}

export function createMemoryPorts(): MemoryPorts {
  return { blobs: new InMemoryBlobStore(), metadata: new InMemoryMetadataStore(), tokens: new InMemoryAuthStore() };
}

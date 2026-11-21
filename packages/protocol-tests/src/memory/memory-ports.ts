import { InMemoryAuthStore } from "./in-memory-auth-store.ts";
import { InMemoryBlobStore } from "./in-memory-blob-store.ts";
import { InMemoryMetadataStore } from "./in-memory-metadata-store.ts";

/**
 * Bundle of in-memory port instances. Key names match registry-core's `RegistryDeps` (blobs, metadata) and `AuthDeps` (tokens),
 * so they are structurally compatible. This folder may import only ports, so it does not import those two types; callers add `now` and `pepper`.
 *
 *   const ports = createMemoryPorts();
 *   const deps: RegistryDeps = { blobs: ports.blobs, metadata: ports.metadata, now };
 *   const auth: AuthDeps = { tokens: ports.tokens, pepper: "test-pepper" };
 *
 * To inject failures, wrap `ports.blobs` / `ports.metadata` in a wrapper that implements the same interface and pass that wrapper in `deps`.
 */
export interface MemoryPorts {
  blobs: InMemoryBlobStore;
  metadata: InMemoryMetadataStore;
  tokens: InMemoryAuthStore;
}

export function createMemoryPorts(): MemoryPorts {
  return { blobs: new InMemoryBlobStore(), metadata: new InMemoryMetadataStore(), tokens: new InMemoryAuthStore() };
}

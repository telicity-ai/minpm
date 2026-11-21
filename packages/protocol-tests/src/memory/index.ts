/**
 * Reference (in-memory) implementations of the ports. registry-core and worker tests use them to exercise usecases without D1 or R2 adapters.
 * Does not use Node built-in modules (also imported from the Workers pool).
 */
export { InMemoryAuthStore } from "./in-memory-auth-store.ts";
export { InMemoryBlobStore, sha512Sri } from "./in-memory-blob-store.ts";
export { InMemoryMetadataStore } from "./in-memory-metadata-store.ts";
export { createMemoryPorts, type MemoryPorts } from "./memory-ports.ts";

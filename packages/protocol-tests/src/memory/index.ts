/**
 * 포트의 참조(in-memory) 구현. registry-core·worker 테스트가 D1·R2 어댑터 없이 usecase를 검증하는 데 쓴다.
 * Node 내장 모듈을 쓰지 않는다 (Workers 풀에서도 import된다).
 */
export { InMemoryAuthStore } from "./in-memory-auth-store.ts";
export { InMemoryBlobStore, sha512Sri } from "./in-memory-blob-store.ts";
export { InMemoryMetadataStore } from "./in-memory-metadata-store.ts";
export { createMemoryPorts, type MemoryPorts } from "./memory-ports.ts";

import type { AuthStore, BlobStore, MetadataStore } from "@minpm/storage-ports";

/**
 * Package-data ports. Concrete adapters are assembled in apps/worker.
 * Created only for a request that has passed authentication (INV-4).
 */
export interface RegistryDeps {
  blobs: BlobStore;
  metadata: MetadataStore;
  /** Clock for pinning time in tests. Omitted means `new Date()`. */
  now?: () => Date;
}

/**
 * Ports needed for authentication. Does not carry package data (blobs, metadata) — the boundary that keeps the auth step off R2/D1 package data (INV-4).
 */
export interface AuthDeps {
  tokens: AuthStore;
  /** `TOKEN_PEPPER` secret. Do not log it. */
  pepper: string;
  now?: () => Date;
}

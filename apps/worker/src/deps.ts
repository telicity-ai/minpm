import { D1AuthStore, D1MetadataStore } from "@minpm/metadata-d1";
import type { AuthDeps, RegistryDeps } from "@minpm/registry-core";
import { R2BindingBlobStore } from "@minpm/storage-r2";

/**
 * The only place that wires concrete storage adapters (§2.3).
 * Splitting auth (`createAuthDeps`) from package data (`createRegistryDeps`) is the INV-4 boundary.
 * The auth step builds only the token store; package-data adapters are built only after authentication succeeds.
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

/**
 * Port contract test suite. Adapters (D1, R2) and the in-memory implementation must pass the same suite.
 * Calls vitest's describe/it, so import it only from test files.
 */
export {
  type AuthStoreFixture,
  authStoreContract,
  sampleAuthCode,
  sampleTokenRecord,
  sampleTrustedPublisher,
} from "./auth-store.contract.ts";
export { blobStoreContract } from "./blob-store.contract.ts";
export { metadataStoreContract } from "./metadata-store.contract.ts";

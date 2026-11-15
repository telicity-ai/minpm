/**
 * 포트 계약 테스트 스위트. 어댑터(D1, R2)와 in-memory 구현이 같은 스위트를 통과해야 한다.
 * vitest의 describe/it을 호출하므로 테스트 파일에서만 import한다.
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

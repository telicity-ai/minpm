import type { AuthStore, BlobStore, MetadataStore } from "@minpm/storage-ports";

/**
 * 패키지 데이터 포트. 구체 어댑터는 apps/worker에서 조립한다.
 * 인증을 통과한 요청에서만 만든다 (INV-4).
 */
export interface RegistryDeps {
  blobs: BlobStore;
  metadata: MetadataStore;
  /** 테스트에서 시각을 고정하기 위한 시계. 생략하면 `new Date()`. */
  now?: () => Date;
}

/**
 * 인증에 필요한 포트. 패키지 데이터(blobs, metadata)를 담지 않는다 — 인증 단계가 R2/D1의 패키지 데이터에 닿지 못하게 하는 경계다 (INV-4).
 */
export interface AuthDeps {
  tokens: AuthStore;
  /** `TOKEN_PEPPER` secret. 로그에 남기지 않는다. */
  pepper: string;
  now?: () => Date;
}

/**
 * 토큰 조회 계약 (ADR-06 §2, §5). Bearer 인증은 이 포트만 읽고 패키지 데이터(BlobStore, MetadataStore)에는 닿지 않는다 (INV-4).
 *
 * M1은 조회만 정의한다. 토큰 발급·회수는 운영자 CLI가 D1에 직접 쓴다(`minpm token ...`, docs/plan/m1.md).
 * 이후 auth code·device 세션 같은 상태가 추가되면 이 포트가 커진다.
 * 이 계약은 `@minpm/protocol-tests/contract`의 `authStoreContract`가 검증한다.
 */
export interface AuthStore {
  /** 공개 식별자로 한 번에 찾는다 (§6.1의 "prefix 조회"). 없으면 null. 만료·회수 여부는 호출자가 판정한다. */
  findTokenByPublicId(publicId: string): Promise<TokenRecord | null>;
}

export type TokenPermission = "read" | "publish" | "admin";

/** 발급 경로 (ADR-06 §4). M1은 `cli`만 발급한다. */
export type TokenIssuedVia = "cli" | "web" | "device" | "oidc";

export interface TokenRecord {
  /** 토큰 원문 `minpm_<publicId>_<secret>`의 공개 식별자. 로그에는 이것만 남긴다. */
  publicId: string;
  /** `HMAC-SHA256(TOKEN_PEPPER, secret)`의 hex. 원문은 저장하지 않는다 (§6.1). */
  tokenHash: string;
  label: string | null;
  /** 발급 주체 (Access 이메일, OIDC sub, CLI 운영자 라벨). */
  subject: string | null;
  issuedVia: TokenIssuedVia;
  permission: TokenPermission;
  /** `@acme` 형태. null이면 제한 없음. */
  packageScopes: string[] | null;
  createdAt: Date;
  /** 만료 없는 토큰은 없다 (ADR-06 §4). */
  expiresAt: Date;
  revokedAt: Date | null;
}

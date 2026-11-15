/**
 * 인증 상태 계약 (ADR-06 §2, §6, ADR-07). 토큰 조회·발급, `minpm login`의 일회용 code, CI OIDC 교환의 신뢰 정책과 `jti`를 다룬다.
 * 패키지 데이터(BlobStore, MetadataStore)에는 닿지 않는다 (INV-4). Bearer 인증과 auth 엔드포인트는 이 포트만 받는다.
 *
 * 운영자 CLI(`minpm token ...`)는 이 포트를 거치지 않고 D1에 직접 쓴다(`@minpm/metadata-d1/token-sql`).
 * 이 계약은 `@minpm/protocol-tests/contract`의 `authStoreContract`가 검증한다.
 */
export interface AuthStore {
  /** 공개 식별자로 한 번에 찾는다 (§6.1의 "prefix 조회"). 없으면 null. 만료·회수 여부는 호출자가 판정한다. */
  findTokenByPublicId(publicId: string): Promise<TokenRecord | null>;

  /** 새 토큰을 기록한다. 같은 `publicId`가 이미 있으면 던진다(덮어쓰지 않는다). */
  insertToken(record: TokenRecord): Promise<void>;

  /**
   * 일회용 code를 기록한다. 같은 `codeHash`가 이미 있으면 던진다.
   * 구현은 `record.createdAt` 시점에 이미 만료된 code를 함께 지워도 된다(정리).
   */
  saveAuthCode(record: AuthCodeRecord): Promise<void>;

  /**
   * code를 꺼내면서 지운다. 같은 code에 대해 동시에 불러도 레코드를 받는 호출은 하나뿐이다(한 번만 쓸 수 있다).
   * 없거나 이미 꺼낸 code면 null. 만료 여부는 호출자가 판정한다.
   */
  takeAuthCode(codeHash: string): Promise<AuthCodeRecord | null>;

  /** 이 패키지의 신뢰 정책(ADR-07 §4)을 모두 돌려준다. 없으면 빈 배열. 운영자 CLI(`minpm trust ...`)가 D1에 직접 쓴다. */
  findTrustedPublishers(packageName: string): Promise<TrustedPublisherRecord[]>;

  /**
   * OIDC JWT의 `(issuer, jti)`를 한 번만 쓰게 한다 (ADR-07 §6). 처음이면 기록하고 true, 이미 있으면 false.
   * 같은 값으로 동시에 불러도 true를 받는 호출은 하나뿐이다. 구현은 `usedAt` 시점에 만료된 기록을 함께 지워도 된다(정리).
   */
  useOidcJti(record: OidcJtiRecord): Promise<boolean>;

  /** `issued_via`가 `oidc`이고 `expiresBefore` 이전에 만료된 토큰을 지운다 (ADR-07 §9). 지운 개수를 돌려준다. */
  purgeExpiredOidcTokens(expiresBefore: Date): Promise<number>;
}

export type TokenPermission = "read" | "publish" | "admin";

/** 발급 경로 (ADR-06 §4). `web`은 브라우저 승인 화면을 거친 `minpm login`이다. */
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
  /**
   * 접근할 수 있는 패키지 (ADR-07 §5). null이면 제한 없음(D1 `package_access = 'all'`).
   * 값이 있으면 그 목록에 든 것만 허용한다. 두 목록이 모두 비면 아무 패키지도 허용하지 않는다.
   */
  grants: TokenGrants | null;
  createdAt: Date;
  /** 만료 없는 토큰은 없다 (ADR-06 §4). */
  expiresAt: Date;
  revokedAt: Date | null;
}

/** `minpm login`(loopback + PKCE)의 일회용 code (ADR-06 §3). code 원문은 담지 않는다. */
export interface AuthCodeRecord {
  /** code 원문의 SHA-256 hex. 조회 키다. */
  codeHash: string;
  /** base64url(SHA-256(code_verifier)). */
  codeChallenge: string;
  /** 승인 때의 `redirect_uri`. 교환 요청의 값과 같아야 한다. */
  redirectUri: string;
  /** 승인한 사람(Access 이메일). 발급할 토큰의 subject다. */
  subject: string;
  /** 발급할 토큰의 권한. 셀프 발급은 `read`다 (ADR-06 §5). */
  permission: TokenPermission;
  createdAt: Date;
  expiresAt: Date;
}

/** 토큰이 접근할 수 있는 패키지 목록. 구현은 각 목록을 중복 없이 정렬해 돌려준다. */
export interface TokenGrants {
  /** `@acme` 형태. 이 scope의 모든 패키지를 허용한다. */
  scopes: string[];
  /** `@acme/ui` 형태의 전체 이름. 그 패키지 하나를 허용한다. */
  packages: string[];
}

/** 신뢰 정책을 둘 수 있는 CI provider (ADR-07 §3). */
export type TrustedPublisherProvider = "github";

/**
 * CI OIDC 교환의 신뢰 정책 (ADR-07 §4). npmjs.com의 trusted publisher와 같은 모양이다.
 * 모든 값은 대소문자를 구분해 정확히 비교한다.
 */
export interface TrustedPublisherRecord {
  id: number;
  /** `@acme/ui` 형태의 전체 이름 */
  packageName: string;
  provider: TrustedPublisherProvider;
  /** GitHub organization 또는 user */
  owner: string;
  /** owner를 뺀 저장소 이름 */
  repository: string;
  /** `.github/workflows/` 아래의 workflow 파일 이름 (`release.yml`) */
  workflow: string;
  /** null이면 environment를 검사하지 않는다. */
  environment: string | null;
  createdAt: Date;
}

/** 교환에 쓴 OIDC JWT의 `jti` (ADR-07 §6). JWT 원문은 담지 않는다. */
export interface OidcJtiRecord {
  issuer: string;
  jti: string;
  /** JWT의 `exp`. 이 시각이 지나면 기록을 지워도 된다(그 JWT는 이미 만료라 교환할 수 없다). */
  expiresAt: Date;
  usedAt: Date;
}

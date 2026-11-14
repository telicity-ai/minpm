/**
 * 패키지·버전·dist-tag 가변 상태의 source of truth 계약 (§2.3, §3.2, ADR-02).
 *
 * 게시는 reserveVersion(STAGING) → BlobStore 기록 → commitVersion(AVAILABLE) 순서로 진행한다 (§5.1).
 * 조회 메서드는 AVAILABLE 버전만 노출한다 (INV-2, INV-3). 버전은 AVAILABLE이 된 뒤 바뀌지 않는다.
 *
 * 이 계약은 `@minpm/protocol-tests/contract`의 `metadataStoreContract`가 검증한다. 어댑터는 그 스위트를 통과해야 한다.
 * 시각은 호출자가 `now`로 넘긴다. 저장소가 자체 시계를 읽지 않으므로 임대 만료를 결정적으로 테스트할 수 있다.
 */
export interface MetadataStore {
  /**
   * STAGING 버전을 만든다. 패키지 행이 없으면 같은 원자 연산 안에서 만든다 (visibility는 처음 만들 때만 적용).
   *
   * 같은 (package, version) 행이 이미 있을 때 (INV-1):
   *   - AVAILABLE                         → VersionConflictError
   *   - STAGING이고 임대가 아직 유효       → VersionConflictError (다른 게시가 진행 중)
   *   - STAGING이고 임대 만료(`<= now`), 또는 FAILED → 그 행을 새 reservation으로 넘겨받는다.
   *       manifest·blob·임대를 새 값으로 바꾸고 새 reservationId를 준다. 한 번도 노출된 적 없는 행이라 불변 규칙을 깨지 않는다.
   *       (열린 결정 "FAILED 버전 재게시"의 임시 기본값. docs/plan/m1.md 참고)
   * 동시에 호출하면 하나만 성공하고 나머지는 VersionConflictError다.
   */
  reserveVersion(input: PublishReservation): Promise<Reservation>;
  /**
   * STAGING → AVAILABLE 전이와 dist-tag 기록을 원자적으로 수행한다 (R9).
   *
   * - reservationId가 현재 행의 reservation과 같고 STAGING이면 커밋한다. 임대가 만료됐어도 아직 넘겨받지 않았다면 커밋할 수 있다.
   * - 이미 같은 reservationId로 AVAILABLE이면 아무것도 바꾸지 않고 성공한다 (응답이 끊긴 뒤 재시도, 멱등).
   * - 행이 없거나, 다른 reservationId로 넘어갔거나, FAILED이면 ReservationLostError.
   * - distTags의 각 태그를 이 버전으로 옮긴다. 패키지 updatedAt을 `now`로 갱신한다.
   */
  commitVersion(input: PublishCommit): Promise<void>;
  /** 패키지와 AVAILABLE 버전 전체, dist-tag. 패키지가 없거나 AVAILABLE 버전이 없으면 null. */
  resolvePackage(name: string): Promise<PackageMetadata | null>;
  /** AVAILABLE 버전 하나. 없거나 AVAILABLE이 아니면 null. tarball 조회의 blob_key 출처다 (§3.1). */
  resolveVersion(name: string, version: string): Promise<VersionRecord | null>;
  /**
   * dist-tag를 옮기거나(version) 지운다(null).
   *
   * - 패키지가 없으면 PackageNotFoundError. 대상 버전이 없거나 AVAILABLE이 아니면 VersionNotAvailableError (INV-3).
   * - 없는 태그를 지우는 것은 오류가 아니다 (멱등). 이 경우 updatedAt은 바뀌지 않는다.
   * - 실제로 바뀐 경우 패키지 updatedAt을 `now`로 갱신한다.
   */
  updateTag(input: TagUpdate): Promise<void>;
  // TODO(M3): 임대 만료 STAGING 조회/FAILED 전이 등 reconcile용 메서드 (§5.2)
}

export type VersionStatus = "STAGING" | "AVAILABLE" | "FAILED";

export type PackageVisibility = "private" | "public";

/** 게시할 tarball의 검증된 정보 (§5.1 Validate 결과) */
export interface BlobRef {
  key: string;
  /** SRI 형식 SHA-512 (`dist.integrity`) */
  integrity: string;
  /** hex SHA-1 (`dist.shasum`) */
  shasum: string;
  sizeBytes: number;
}

export interface PublishReservation {
  packageName: string;
  version: string;
  visibility: PackageVisibility;
  /** packument `versions[version]`에 들어갈 manifest. dist.tarball은 넣지 않는다 (§3.1). */
  manifest: Record<string, unknown>;
  blob: BlobRef;
  /** 예약 시각. 임대 만료 판정의 기준이다. */
  now: Date;
  leaseMs: number;
}

export interface Reservation {
  reservationId: string;
  /** `now + leaseMs` */
  leaseExpiresAt: Date;
}

export interface PublishCommit {
  reservationId: string;
  packageName: string;
  version: string;
  /** 커밋과 함께 이 버전을 가리키게 할 dist-tag 목록 (보통 `latest`) */
  distTags: string[];
  now: Date;
}

export interface PackageMetadata {
  name: string;
  visibility: PackageVisibility;
  createdAt: Date;
  /** 메타데이터 revision. 버전 커밋이나 dist-tag 변경 때마다 갱신한다. packument ETag 계산에 쓴다 (§4.2). */
  updatedAt: Date;
  /** AVAILABLE 버전만 포함한다. publishedAt 오름차순. */
  versions: VersionRecord[];
  /** tag → version */
  distTags: Record<string, string>;
}

export interface VersionRecord {
  version: string;
  blob: BlobRef;
  manifest: Record<string, unknown>;
  publishedAt: Date;
}

export interface TagUpdate {
  packageName: string;
  tag: string;
  /** null이면 태그를 삭제한다. 대상 버전은 AVAILABLE이어야 한다 (INV-3). */
  version: string | null;
  now: Date;
}

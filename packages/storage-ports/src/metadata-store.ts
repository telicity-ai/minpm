/**
 * 패키지·버전·dist-tag 가변 상태의 source of truth 계약 (§2.3, §3.2, ADR-02).
 *
 * 게시는 reserveVersion(STAGING) → BlobStore 기록 → commitVersion(AVAILABLE) 순서로 진행한다 (§5.1).
 * 조회 메서드는 AVAILABLE 버전만 노출한다.
 */
export interface MetadataStore {
  /** STAGING 버전을 만든다. 같은 (package, version)이 있으면 VersionConflictError를 던진다. */
  reserveVersion(input: PublishReservation): Promise<Reservation>;
  /** 같은 reservation에 대해서만 STAGING → AVAILABLE 전이와 dist-tag 기록을 원자적으로 수행한다. */
  commitVersion(input: PublishCommit): Promise<void>;
  resolvePackage(name: string): Promise<PackageMetadata | null>;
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
  /** packument `versions[version]`에 들어갈 manifest */
  manifest: Record<string, unknown>;
  blob: BlobRef;
  leaseMs: number;
}

export interface Reservation {
  reservationId: string;
  leaseExpiresAt: Date;
}

export interface PublishCommit {
  reservationId: string;
  packageName: string;
  version: string;
  /** 커밋과 함께 이 버전을 가리키게 할 dist-tag 목록 (보통 `latest`) */
  distTags: string[];
}

export interface PackageMetadata {
  name: string;
  visibility: PackageVisibility;
  createdAt: Date;
  /** 메타데이터 revision. packument ETag 계산에 쓴다 (§4.2). */
  updatedAt: Date;
  /** AVAILABLE 버전만 포함한다. */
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
}

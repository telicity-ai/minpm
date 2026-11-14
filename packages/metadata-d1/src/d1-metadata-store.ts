import {
  type MetadataStore,
  type PackageMetadata,
  PackageNotFoundError,
  type PackageVisibility,
  type PublishCommit,
  type PublishReservation,
  type Reservation,
  ReservationLostError,
  type TagUpdate,
  VersionConflictError,
  VersionNotAvailableError,
  type VersionRecord,
} from "@minpm/storage-ports";

/**
 * D1 기반 MetadataStore (§2.3, §3.2).
 *
 * 계약은 `storage-ports/src/metadata-store.ts`, 검증은 `metadataStoreContract`다.
 *
 * 쓰기는 모두 D1 `batch()`(한 트랜잭션)다 (R9). batch는 앞 문장의 결과를 JS가 읽어 다음 문장을 만들 수 없으므로
 * 조건(reservation 일치, 상태, 임대)은 SQL 안의 가드로 건다. 가드가 거짓이면 오류가 아니라 0행 변경이고,
 * 호출한 메서드가 변경 행 수나 후속 SELECT로 결과를 판정한다.
 */
export class D1MetadataStore implements MetadataStore {
  readonly #db: D1Database;

  constructor(db: D1Database) {
    this.#db = db;
  }

  async reserveVersion(input: PublishReservation): Promise<Reservation> {
    const reservationId = crypto.randomUUID();
    const leaseExpiresAt = input.now.getTime() + input.leaseMs;
    const now = input.now.getTime();
    const db = this.#db;
    const results = await db.batch([
      // visibility는 처음 만들 때만 적용한다. 이미 있는 패키지는 건드리지 않는다.
      db
        .prepare(
          `INSERT INTO packages (name, visibility, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)
           ON CONFLICT (name) DO NOTHING`,
        )
        .bind(input.packageName, input.visibility, now),
      // INSERT OR REPLACE는 versions.id를 바꿔 dist_tags FK를 깨므로 쓰지 않는다.
      // 넘겨받을 수 있는 행(FAILED, 임대 만료 STAGING)만 WHERE를 통과한다. 동시 호출은 쓰기 직렬화로 하나만 이긴다.
      db
        .prepare(
          `INSERT INTO versions
             (package_id, version, status, blob_key, integrity, shasum, size_bytes, manifest_json, reservation_id, lease_expires_at)
           VALUES ((SELECT id FROM packages WHERE name = ?1), ?2, 'STAGING', ?3, ?4, ?5, ?6, ?7, ?8, ?9)
           ON CONFLICT (package_id, version) DO UPDATE SET
             status = 'STAGING',
             blob_key = excluded.blob_key,
             integrity = excluded.integrity,
             shasum = excluded.shasum,
             size_bytes = excluded.size_bytes,
             manifest_json = excluded.manifest_json,
             reservation_id = excluded.reservation_id,
             lease_expires_at = excluded.lease_expires_at,
             published_at = NULL
           WHERE versions.status = 'FAILED'
              OR (versions.status = 'STAGING' AND versions.lease_expires_at <= ?10)
           RETURNING id`,
        )
        .bind(
          input.packageName,
          input.version,
          input.blob.key,
          input.blob.integrity,
          input.blob.shasum,
          input.blob.sizeBytes,
          JSON.stringify(input.manifest),
          reservationId,
          leaseExpiresAt,
          now,
        ),
    ]);
    if ((results[1]?.results.length ?? 0) === 0) {
      throw new VersionConflictError(input.packageName, input.version);
    }
    return { reservationId, leaseExpiresAt: new Date(leaseExpiresAt) };
  }

  async commitVersion(input: PublishCommit): Promise<void> {
    const now = input.now.getTime();
    const db = this.#db;
    // 가드가 "커밋 전 상태(STAGING + 같은 reservation)"에 걸려야 하므로 상태를 바꾸는 UPDATE를 맨 끝에 둔다.
    // 앞 문장은 같은 가드로 자기 행만 바꾸고, 이미 AVAILABLE인 재호출이나 남의 reservation에서는 아무것도 바꾸지 않는다.
    const guard = `FROM versions v JOIN packages p ON p.id = v.package_id
                   WHERE p.name = ?1 AND v.version = ?2 AND v.reservation_id = ?3 AND v.status = 'STAGING'`;
    const statements = [
      ...input.distTags.map((tag) =>
        db
          .prepare(
            `INSERT INTO dist_tags (package_id, tag, version_id) SELECT v.package_id, ?4, v.id ${guard}
             ON CONFLICT (package_id, tag) DO UPDATE SET version_id = excluded.version_id`,
          )
          .bind(input.packageName, input.version, input.reservationId, tag),
      ),
      db
        .prepare(`UPDATE packages SET updated_at = ?4 WHERE name = ?1 AND EXISTS (SELECT 1 ${guard})`)
        .bind(input.packageName, input.version, input.reservationId, now),
      db
        .prepare(
          `UPDATE versions SET status = 'AVAILABLE', published_at = ?4
           WHERE package_id = (SELECT id FROM packages WHERE name = ?1)
             AND version = ?2 AND reservation_id = ?3 AND status = 'STAGING'`,
        )
        .bind(input.packageName, input.version, input.reservationId, now),
    ];
    const results = await db.batch(statements);
    if (results[results.length - 1]?.meta.changes === 1) {
      return;
    }
    // 멱등 재호출(같은 reservation으로 이미 AVAILABLE)만 성공이다.
    const row = await db
      .prepare(
        `SELECT v.status AS status, v.reservation_id AS reservation_id
         FROM versions v JOIN packages p ON p.id = v.package_id WHERE p.name = ?1 AND v.version = ?2`,
      )
      .bind(input.packageName, input.version)
      .first<{ status: string; reservation_id: string | null }>();
    if (row?.status === "AVAILABLE" && row.reservation_id === input.reservationId) {
      return;
    }
    throw new ReservationLostError(input.reservationId);
  }

  async resolvePackage(name: string): Promise<PackageMetadata | null> {
    const db = this.#db;
    // 세 조회를 한 batch로 읽어 같은 스냅샷을 쓴다.
    const [pkgResult, versionsResult, tagsResult] = await db.batch([
      db.prepare("SELECT name, visibility, created_at, updated_at FROM packages WHERE name = ?1").bind(name),
      db
        .prepare(
          `SELECT v.version, v.blob_key, v.integrity, v.shasum, v.size_bytes, v.manifest_json, v.published_at
           FROM versions v JOIN packages p ON p.id = v.package_id
           WHERE p.name = ?1 AND v.status = 'AVAILABLE' ORDER BY v.published_at, v.id`,
        )
        .bind(name),
      db
        .prepare(
          `SELECT d.tag AS tag, v.version AS version
           FROM dist_tags d JOIN versions v ON v.id = d.version_id JOIN packages p ON p.id = d.package_id
           WHERE p.name = ?1 AND v.status = 'AVAILABLE'`,
        )
        .bind(name),
    ]);
    const pkg = (pkgResult?.results as PackageRow[] | undefined)?.[0];
    const versionRows = (versionsResult?.results ?? []) as VersionRow[];
    if (!pkg || versionRows.length === 0) {
      return null;
    }
    const distTags: Record<string, string> = {};
    for (const t of (tagsResult?.results ?? []) as { tag: string; version: string }[]) {
      distTags[t.tag] = t.version;
    }
    return {
      name: pkg.name,
      visibility: pkg.visibility,
      createdAt: new Date(pkg.created_at),
      updatedAt: new Date(pkg.updated_at),
      versions: versionRows.map((row) => toVersionRecord(name, row)),
      distTags,
    };
  }

  async resolveVersion(name: string, version: string): Promise<VersionRecord | null> {
    const row = await this.#db
      .prepare(
        `SELECT v.version, v.blob_key, v.integrity, v.shasum, v.size_bytes, v.manifest_json, v.published_at
         FROM versions v JOIN packages p ON p.id = v.package_id
         WHERE p.name = ?1 AND v.version = ?2 AND v.status = 'AVAILABLE'`,
      )
      .bind(name, version)
      .first<VersionRow>();
    return row ? toVersionRecord(name, row) : null;
  }

  async updateTag(input: TagUpdate): Promise<void> {
    const db = this.#db;
    const now = input.now.getTime();
    // 오류 판정용 사전 조회. AVAILABLE은 되돌아가지 않으므로 이후 쓰기와 어긋나도 안전하다.
    const state = await db
      .prepare(
        `SELECT
           (SELECT COUNT(*) FROM versions v JOIN packages p ON p.id = v.package_id
             WHERE p.name = ?1 AND v.status = 'AVAILABLE') AS available_count,
           (SELECT v.status FROM versions v JOIN packages p ON p.id = v.package_id
             WHERE p.name = ?1 AND v.version = ?2) AS target_status`,
      )
      .bind(input.packageName, input.version)
      .first<{ available_count: number; target_status: string | null }>();
    if (!state || state.available_count === 0) {
      throw new PackageNotFoundError(input.packageName);
    }
    if (input.version === null) {
      // 태그가 있을 때만 updated_at을 올려야 하므로 UPDATE를 DELETE보다 먼저 둔다.
      await db.batch([
        db
          .prepare(
            `UPDATE packages SET updated_at = ?3 WHERE name = ?1
               AND EXISTS (SELECT 1 FROM dist_tags d WHERE d.package_id = packages.id AND d.tag = ?2)`,
          )
          .bind(input.packageName, input.tag, now),
        db
          .prepare(`DELETE FROM dist_tags WHERE tag = ?2 AND package_id = (SELECT id FROM packages WHERE name = ?1)`)
          .bind(input.packageName, input.tag),
      ]);
      return;
    }
    if (state.target_status !== "AVAILABLE") {
      throw new VersionNotAvailableError(input.packageName, input.version);
    }
    const guard = `FROM versions v JOIN packages p ON p.id = v.package_id
                   WHERE p.name = ?1 AND v.version = ?2 AND v.status = 'AVAILABLE'`;
    await db.batch([
      db
        .prepare(
          `INSERT INTO dist_tags (package_id, tag, version_id) SELECT v.package_id, ?3, v.id ${guard}
           ON CONFLICT (package_id, tag) DO UPDATE SET version_id = excluded.version_id`,
        )
        .bind(input.packageName, input.version, input.tag),
      db
        .prepare(`UPDATE packages SET updated_at = ?3 WHERE name = ?1 AND EXISTS (SELECT 1 ${guard})`)
        .bind(input.packageName, input.version, now),
    ]);
  }
}

interface PackageRow {
  name: string;
  visibility: PackageVisibility;
  created_at: number;
  updated_at: number;
}

interface VersionRow {
  version: string;
  blob_key: string | null;
  integrity: string | null;
  shasum: string | null;
  size_bytes: number | null;
  manifest_json: string | null;
  published_at: number | null;
}

function toVersionRecord(packageName: string, row: VersionRow): VersionRecord {
  // AVAILABLE 행은 이 저장소가 모든 값을 채워 쓴다. NULL이면 손상이므로 기본값으로 덮지 않고 드러낸다.
  if (
    row.blob_key === null ||
    row.integrity === null ||
    row.shasum === null ||
    row.size_bytes === null ||
    row.manifest_json === null ||
    row.published_at === null
  ) {
    throw new Error(`AVAILABLE version ${packageName}@${row.version} has NULL metadata columns (corrupt row)`);
  }
  return {
    version: row.version,
    blob: { key: row.blob_key, integrity: row.integrity, shasum: row.shasum, sizeBytes: row.size_bytes },
    manifest: JSON.parse(row.manifest_json) as Record<string, unknown>,
    publishedAt: new Date(row.published_at),
  };
}

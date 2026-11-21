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
 * D1 MetadataStore (§2.3, §3.2).
 *
 * Contract: `storage-ports/src/metadata-store.ts`. Verified by `metadataStoreContract`.
 *
 * Every write is a D1 `batch()` (one transaction) (R9). A batch cannot let JS read one statement's result to build the next,
 * so conditions (reservation match, status, lease) are SQL guards. A false guard changes 0 rows rather than raising,
 * and the calling method decides from the change count or a follow-up SELECT.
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
      // visibility applies only on first create. An existing package is left alone.
      db
        .prepare(
          `INSERT INTO packages (name, visibility, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)
           ON CONFLICT (name) DO NOTHING`,
        )
        .bind(input.packageName, input.visibility, now),
      // Do not use INSERT OR REPLACE: it changes versions.id and breaks the dist_tags FK.
      // Only rows that can be taken over (FAILED, lease-expired STAGING) pass the WHERE. Concurrent calls serialize writes so only one wins.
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
    // The guard must match the pre-commit state (STAGING + same reservation), so the status UPDATE is last.
    // Earlier statements change only that row under the same guard. A retry that is already AVAILABLE, or someone else's reservation, changes nothing.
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
    // Only an idempotent retry (already AVAILABLE with the same reservation) succeeds.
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
    // Read the three queries in one batch so they share one snapshot.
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
    // Pre-read used only to choose the error. AVAILABLE does not go backwards, so a later write cannot disagree unsafely.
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
      // updated_at must move only when the tag exists, so UPDATE comes before DELETE.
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
  // This store writes every column of an AVAILABLE row. NULL means corruption, so surface it instead of filling a default.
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

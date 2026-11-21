import {
  type BlobRef,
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
  type VersionStatus,
} from "@minpm/storage-ports";

interface VersionRow {
  version: string;
  status: VersionStatus;
  blob: BlobRef;
  manifest: Record<string, unknown>;
  reservationId: string;
  leaseExpiresAt: Date;
  publishedAt: Date | null;
}

interface PackageRow {
  name: string;
  visibility: PackageVisibility;
  createdAt: Date;
  updatedAt: Date;
  versions: Map<string, VersionRow>;
  distTags: Map<string, string>;
}

/** Reference implementation of the MetadataStore contract. Single-threaded, so each method is atomic. */
export class InMemoryMetadataStore implements MetadataStore {
  readonly #packages = new Map<string, PackageRow>();
  #seq = 0;

  async reserveVersion(input: PublishReservation): Promise<Reservation> {
    let pkg = this.#packages.get(input.packageName);
    if (!pkg) {
      pkg = {
        name: input.packageName,
        visibility: input.visibility,
        createdAt: input.now,
        updatedAt: input.now,
        versions: new Map(),
        distTags: new Map(),
      };
      this.#packages.set(input.packageName, pkg);
    }
    const existing = pkg.versions.get(input.version);
    if (existing) {
      const takeover =
        existing.status === "FAILED" ||
        (existing.status === "STAGING" && existing.leaseExpiresAt.getTime() <= input.now.getTime());
      if (!takeover) {
        throw new VersionConflictError(input.packageName, input.version);
      }
    }
    const reservation: Reservation = {
      reservationId: `res-${++this.#seq}`,
      leaseExpiresAt: new Date(input.now.getTime() + input.leaseMs),
    };
    pkg.versions.set(input.version, {
      version: input.version,
      status: "STAGING",
      blob: input.blob,
      manifest: input.manifest,
      reservationId: reservation.reservationId,
      leaseExpiresAt: reservation.leaseExpiresAt,
      publishedAt: null,
    });
    return reservation;
  }

  async commitVersion(input: PublishCommit): Promise<void> {
    const row = this.#packages.get(input.packageName)?.versions.get(input.version);
    if (!row || row.reservationId !== input.reservationId || row.status === "FAILED") {
      throw new ReservationLostError(input.reservationId);
    }
    if (row.status === "AVAILABLE") {
      return;
    }
    const pkg = this.#packages.get(input.packageName) as PackageRow;
    row.status = "AVAILABLE";
    row.publishedAt = input.now;
    for (const tag of input.distTags) {
      pkg.distTags.set(tag, input.version);
    }
    pkg.updatedAt = input.now;
  }

  async resolvePackage(name: string): Promise<PackageMetadata | null> {
    const pkg = this.#packages.get(name);
    if (!pkg) {
      return null;
    }
    const versions = [...pkg.versions.values()].filter(isAvailable).map(toRecord);
    if (versions.length === 0) {
      return null;
    }
    versions.sort((a, b) => a.publishedAt.getTime() - b.publishedAt.getTime());
    return {
      name: pkg.name,
      visibility: pkg.visibility,
      createdAt: pkg.createdAt,
      updatedAt: pkg.updatedAt,
      versions,
      distTags: Object.fromEntries(pkg.distTags),
    };
  }

  async resolveVersion(name: string, version: string): Promise<VersionRecord | null> {
    const row = this.#packages.get(name)?.versions.get(version);
    return row && isAvailable(row) ? toRecord(row) : null;
  }

  async updateTag(input: TagUpdate): Promise<void> {
    const pkg = this.#packages.get(input.packageName);
    if (!pkg || ![...pkg.versions.values()].some(isAvailable)) {
      throw new PackageNotFoundError(input.packageName);
    }
    if (input.version === null) {
      if (pkg.distTags.delete(input.tag)) {
        pkg.updatedAt = input.now;
      }
      return;
    }
    const target = pkg.versions.get(input.version);
    if (!target || !isAvailable(target)) {
      throw new VersionNotAvailableError(input.packageName, input.version);
    }
    pkg.distTags.set(input.tag, input.version);
    pkg.updatedAt = input.now;
  }
}

type AvailableRow = VersionRow & { publishedAt: Date };

function isAvailable(row: VersionRow): row is AvailableRow {
  return row.status === "AVAILABLE" && row.publishedAt !== null;
}

function toRecord(row: AvailableRow): VersionRecord {
  return { version: row.version, blob: row.blob, manifest: row.manifest, publishedAt: row.publishedAt };
}

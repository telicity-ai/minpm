import {
  type BlobRef,
  type MetadataStore,
  PackageNotFoundError,
  ReservationLostError,
  VersionConflictError,
  VersionNotAvailableError,
} from "@minpm/storage-ports";
import { describe, expect, it } from "vitest";

const T0 = new Date("2026-01-01T00:00:00.000Z");
const LEASE_MS = 60_000;
const at = (ms: number) => new Date(T0.getTime() + ms);

const blobRef = (seed: string): BlobRef => ({
  key: `blobs/sha512/${seed}.tgz`,
  integrity: `sha512-${seed}`,
  shasum: "a".repeat(40),
  sizeBytes: 100,
});

/** Makes a fresh package name each time so tests do not collide even on a shared store (D1). */
const uniqueName = () => `@contract/p-${crypto.randomUUID().slice(0, 8)}`;

/**
 * MetadataStore contract (`storage-ports/src/metadata-store.ts`). Every adapter must pass it.
 * Time is taken only from the input `now`, so lease expiry is tested without moving the clock.
 */
export function metadataStoreContract(label: string, createStore: () => MetadataStore | Promise<MetadataStore>): void {
  describe(`MetadataStore contract: ${label}`, () => {
    async function setup() {
      const store = await createStore();
      const name = uniqueName();
      const reserve = (version: string, now = T0, seed = version) =>
        store.reserveVersion({
          packageName: name,
          version,
          visibility: "private",
          manifest: { name, version },
          blob: blobRef(seed),
          now,
          leaseMs: LEASE_MS,
        });
      const commit = (version: string, reservationId: string, distTags: string[] = ["latest"], now = T0) =>
        store.commitVersion({ reservationId, packageName: name, version, distTags, now });
      const publish = async (version: string, distTags: string[] = ["latest"], now = T0) => {
        const r = await reserve(version, now);
        await commit(version, r.reservationId, distTags, now);
      };
      return { store, name, reserve, commit, publish };
    }

    it("reserve returns a lease expiry of now + leaseMs", async () => {
      const { reserve } = await setup();
      const r = await reserve("1.0.0");
      expect(r.reservationId).toBeTruthy();
      expect(r.leaseExpiresAt.getTime()).toBe(T0.getTime() + LEASE_MS);
    });

    it("a STAGING version is not visible to reads (null when the package has no AVAILABLE version)", async () => {
      const { store, name, reserve } = await setup();
      await reserve("1.0.0");
      expect(await store.resolvePackage(name)).toBeNull();
      expect(await store.resolveVersion(name, "1.0.0")).toBeNull();
    });

    it("commit makes the version AVAILABLE and records the dist-tag", async () => {
      const { store, name, publish } = await setup();
      await publish("1.0.0", ["latest", "next"], at(1000));
      const pkg = await store.resolvePackage(name);
      expect(pkg).toMatchObject({ name, visibility: "private", distTags: { latest: "1.0.0", next: "1.0.0" } });
      expect(pkg?.versions.map((v) => v.version)).toEqual(["1.0.0"]);
      expect(pkg?.versions[0]).toMatchObject({ manifest: { name, version: "1.0.0" }, blob: blobRef("1.0.0") });
      expect(pkg?.versions[0]?.publishedAt).toEqual(at(1000));
      expect(pkg?.updatedAt).toEqual(at(1000));
      expect(await store.resolveVersion(name, "1.0.0")).toMatchObject({ version: "1.0.0", blob: blobRef("1.0.0") });
    });

    it("INV-1: reserving an AVAILABLE version again throws VersionConflictError", async () => {
      const { reserve, publish } = await setup();
      await publish("1.0.0");
      await expect(reserve("1.0.0", at(LEASE_MS * 10))).rejects.toThrow(VersionConflictError);
    });

    it("INV-1: reserving a STAGING version whose lease is still valid throws VersionConflictError", async () => {
      const { reserve } = await setup();
      await reserve("1.0.0");
      await expect(reserve("1.0.0", at(LEASE_MS - 1))).rejects.toThrow(VersionConflictError);
    });

    it("concurrent reserves yield exactly one success", async () => {
      const { reserve } = await setup();
      const results = await Promise.allSettled(Array.from({ length: 8 }, () => reserve("1.0.0")));
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      for (const r of results) {
        if (r.status === "rejected") {
          expect(r.reason).toBeInstanceOf(VersionConflictError);
        }
      }
    });

    it("an expired STAGING lease is taken over by a new reservation, and the previous reservation's commit is rejected", async () => {
      const { store, name, reserve, commit } = await setup();
      const first = await reserve("1.0.0", T0, "first");
      const second = await reserve("1.0.0", at(LEASE_MS), "second");
      expect(second.reservationId).not.toBe(first.reservationId);
      await expect(commit("1.0.0", first.reservationId)).rejects.toThrow(ReservationLostError);
      await commit("1.0.0", second.reservationId);
      expect((await store.resolveVersion(name, "1.0.0"))?.blob).toEqual(blobRef("second"));
    });

    it("an expired lease can still be committed if it has not been taken over", async () => {
      const { store, name, reserve, commit } = await setup();
      const r = await reserve("1.0.0");
      await commit("1.0.0", r.reservationId, ["latest"], at(LEASE_MS * 5));
      expect(await store.resolveVersion(name, "1.0.0")).not.toBeNull();
    });

    it("committing the same reservation again succeeds and changes nothing (idempotent)", async () => {
      const { store, name, reserve, commit } = await setup();
      const r = await reserve("1.0.0");
      await commit("1.0.0", r.reservationId, ["latest"], at(1000));
      await commit("1.0.0", r.reservationId, ["latest"], at(9000));
      const pkg = await store.resolvePackage(name);
      expect(pkg?.versions[0]?.publishedAt).toEqual(at(1000));
      expect(pkg?.updatedAt).toEqual(at(1000));
    });

    it("a missing reservation or a different reservationId throws ReservationLostError", async () => {
      const { reserve, commit } = await setup();
      await expect(commit("9.9.9", "nope")).rejects.toThrow(ReservationLostError);
      await reserve("1.0.0");
      await expect(commit("1.0.0", "someone-else")).rejects.toThrow(ReservationLostError);
    });

    it("versions are returned in publishedAt ascending order", async () => {
      const { store, name, publish } = await setup();
      await publish("1.1.0", ["latest"], at(2000));
      await publish("1.0.0", [], at(1000));
      const pkg = await store.resolvePackage(name);
      expect(pkg?.versions.map((v) => v.version)).toEqual(["1.0.0", "1.1.0"]);
    });

    it("updateTag moves a tag only onto an AVAILABLE version and updates updatedAt (INV-3)", async () => {
      const { store, name, reserve, publish } = await setup();
      await publish("1.0.0");
      await publish("1.1.0", [], at(1000));
      await reserve("2.0.0", at(1000)); // STAGING
      await store.updateTag({ packageName: name, tag: "beta", version: "1.1.0", now: at(5000) });
      const pkg = await store.resolvePackage(name);
      expect(pkg?.distTags).toEqual({ latest: "1.0.0", beta: "1.1.0" });
      expect(pkg?.updatedAt).toEqual(at(5000));
      await expect(
        store.updateTag({ packageName: name, tag: "beta", version: "2.0.0", now: at(6000) }),
      ).rejects.toThrow(VersionNotAvailableError);
      await expect(
        store.updateTag({ packageName: name, tag: "beta", version: "3.0.0", now: at(6000) }),
      ).rejects.toThrow(VersionNotAvailableError);
    });

    it("updateTag(null) deletes the tag; deleting a missing tag is not an error and leaves updatedAt unchanged", async () => {
      const { store, name, publish } = await setup();
      await publish("1.0.0", ["latest", "next"], at(1000));
      await store.updateTag({ packageName: name, tag: "next", version: null, now: at(2000) });
      expect((await store.resolvePackage(name))?.distTags).toEqual({ latest: "1.0.0" });
      await store.updateTag({ packageName: name, tag: "next", version: null, now: at(3000) });
      expect((await store.resolvePackage(name))?.updatedAt).toEqual(at(2000));
    });

    it("updateTag on a missing package throws PackageNotFoundError", async () => {
      const { store } = await setup();
      await expect(
        store.updateTag({ packageName: uniqueName(), tag: "latest", version: "1.0.0", now: T0 }),
      ).rejects.toThrow(PackageNotFoundError);
    });

    it("looking up a missing package or version is null", async () => {
      const { store, name, publish } = await setup();
      expect(await store.resolvePackage(uniqueName())).toBeNull();
      await publish("1.0.0");
      expect(await store.resolveVersion(name, "2.0.0")).toBeNull();
    });
  });
}

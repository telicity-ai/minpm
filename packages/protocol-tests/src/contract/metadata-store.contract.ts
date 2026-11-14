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

/** 공유 저장소(D1)에서도 테스트가 겹치지 않게 패키지 이름을 매번 새로 만든다. */
const uniqueName = () => `@contract/p-${crypto.randomUUID().slice(0, 8)}`;

/**
 * MetadataStore 계약 (`storage-ports/src/metadata-store.ts`). 모든 어댑터가 통과해야 한다.
 * 시각은 입력의 `now`로만 정해지므로 임대 만료를 시계 조작 없이 검사한다.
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

    it("reserve는 임대 만료 시각을 now + leaseMs로 돌려준다", async () => {
      const { reserve } = await setup();
      const r = await reserve("1.0.0");
      expect(r.reservationId).toBeTruthy();
      expect(r.leaseExpiresAt.getTime()).toBe(T0.getTime() + LEASE_MS);
    });

    it("STAGING 버전은 조회에 노출되지 않는다 (패키지에 AVAILABLE이 없으면 null)", async () => {
      const { store, name, reserve } = await setup();
      await reserve("1.0.0");
      expect(await store.resolvePackage(name)).toBeNull();
      expect(await store.resolveVersion(name, "1.0.0")).toBeNull();
    });

    it("commit하면 AVAILABLE이 되고 dist-tag가 기록된다", async () => {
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

    it("INV-1: AVAILABLE 버전을 다시 예약하면 VersionConflictError", async () => {
      const { reserve, publish } = await setup();
      await publish("1.0.0");
      await expect(reserve("1.0.0", at(LEASE_MS * 10))).rejects.toThrow(VersionConflictError);
    });

    it("INV-1: 임대가 유효한 STAGING을 다시 예약하면 VersionConflictError", async () => {
      const { reserve } = await setup();
      await reserve("1.0.0");
      await expect(reserve("1.0.0", at(LEASE_MS - 1))).rejects.toThrow(VersionConflictError);
    });

    it("동시 예약에서 성공은 정확히 하나", async () => {
      const { reserve } = await setup();
      const results = await Promise.allSettled(Array.from({ length: 8 }, () => reserve("1.0.0")));
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      for (const r of results) {
        if (r.status === "rejected") {
          expect(r.reason).toBeInstanceOf(VersionConflictError);
        }
      }
    });

    it("임대가 만료된 STAGING은 새 reservation으로 넘겨받고, 이전 reservation의 commit은 거부된다", async () => {
      const { store, name, reserve, commit } = await setup();
      const first = await reserve("1.0.0", T0, "first");
      const second = await reserve("1.0.0", at(LEASE_MS), "second");
      expect(second.reservationId).not.toBe(first.reservationId);
      await expect(commit("1.0.0", first.reservationId)).rejects.toThrow(ReservationLostError);
      await commit("1.0.0", second.reservationId);
      expect((await store.resolveVersion(name, "1.0.0"))?.blob).toEqual(blobRef("second"));
    });

    it("임대가 만료됐어도 아직 넘겨받지 않았다면 commit할 수 있다", async () => {
      const { store, name, reserve, commit } = await setup();
      const r = await reserve("1.0.0");
      await commit("1.0.0", r.reservationId, ["latest"], at(LEASE_MS * 5));
      expect(await store.resolveVersion(name, "1.0.0")).not.toBeNull();
    });

    it("같은 reservation의 commit을 다시 호출하면 아무것도 바꾸지 않고 성공한다 (멱등)", async () => {
      const { store, name, reserve, commit } = await setup();
      const r = await reserve("1.0.0");
      await commit("1.0.0", r.reservationId, ["latest"], at(1000));
      await commit("1.0.0", r.reservationId, ["latest"], at(9000));
      const pkg = await store.resolvePackage(name);
      expect(pkg?.versions[0]?.publishedAt).toEqual(at(1000));
      expect(pkg?.updatedAt).toEqual(at(1000));
    });

    it("없는 reservation이나 다른 reservationId의 commit은 ReservationLostError", async () => {
      const { reserve, commit } = await setup();
      await expect(commit("9.9.9", "nope")).rejects.toThrow(ReservationLostError);
      await reserve("1.0.0");
      await expect(commit("1.0.0", "someone-else")).rejects.toThrow(ReservationLostError);
    });

    it("버전은 publishedAt 오름차순으로 돌려준다", async () => {
      const { store, name, publish } = await setup();
      await publish("1.1.0", ["latest"], at(2000));
      await publish("1.0.0", [], at(1000));
      const pkg = await store.resolvePackage(name);
      expect(pkg?.versions.map((v) => v.version)).toEqual(["1.0.0", "1.1.0"]);
    });

    it("updateTag는 AVAILABLE 버전으로만 태그를 옮기고 updatedAt을 갱신한다 (INV-3)", async () => {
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

    it("updateTag(null)은 태그를 지우고, 없는 태그를 지워도 오류가 아니며 updatedAt은 그대로다", async () => {
      const { store, name, publish } = await setup();
      await publish("1.0.0", ["latest", "next"], at(1000));
      await store.updateTag({ packageName: name, tag: "next", version: null, now: at(2000) });
      expect((await store.resolvePackage(name))?.distTags).toEqual({ latest: "1.0.0" });
      await store.updateTag({ packageName: name, tag: "next", version: null, now: at(3000) });
      expect((await store.resolvePackage(name))?.updatedAt).toEqual(at(2000));
    });

    it("없는 패키지에 updateTag하면 PackageNotFoundError", async () => {
      const { store } = await setup();
      await expect(
        store.updateTag({ packageName: uniqueName(), tag: "latest", version: "1.0.0", now: T0 }),
      ).rejects.toThrow(PackageNotFoundError);
    });

    it("없는 패키지·버전 조회는 null", async () => {
      const { store, name, publish } = await setup();
      expect(await store.resolvePackage(uniqueName())).toBeNull();
      await publish("1.0.0");
      expect(await store.resolveVersion(name, "2.0.0")).toBeNull();
    });
  });
}

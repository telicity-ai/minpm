import { env } from "cloudflare:workers";
import { D1MetadataStore } from "@minpm/metadata-d1";
import { metadataStoreContract } from "@minpm/protocol-tests/contract";
import { describe, expect, it } from "vitest";

metadataStoreContract("d1", () => new D1MetadataStore(env.DB));

// worker는 storage-ports를 직접 의존하지 않으므로 오류는 클래스 대신 name으로 확인한다.
// 계약 스위트가 다루지 못하는 D1 고유 동작. D1 상태가 테스트 간 공유되므로 패키지 이름을 매번 새로 만들고 테이블을 비우지 않는다.
describe("D1MetadataStore (D1 specifics)", () => {
  const T0 = new Date("2026-01-01T00:00:00.000Z");
  const LEASE_MS = 60_000;
  const at = (ms: number) => new Date(T0.getTime() + ms);

  function setup() {
    const store = new D1MetadataStore(env.DB);
    const name = `@d1/p-${crypto.randomUUID()}`;
    const reserve = (version: string, now = T0, visibility: "private" | "public" = "private", seed = version) =>
      store.reserveVersion({
        packageName: name,
        version,
        visibility,
        manifest: { name, version },
        blob: { key: `blobs/${seed}.tgz`, integrity: `sha512-${seed}`, shasum: "a".repeat(40), sizeBytes: 1 },
        now,
        leaseMs: LEASE_MS,
      });
    const commit = (version: string, reservationId: string, distTags: string[] = ["latest"], now = T0) =>
      store.commitVersion({ reservationId, packageName: name, version, distTags, now });
    const versionRow = (version: string) =>
      env.DB.prepare(
        `SELECT v.id, v.status, v.reservation_id, v.blob_key FROM versions v JOIN packages p ON p.id = v.package_id
         WHERE p.name = ?1 AND v.version = ?2`,
      )
        .bind(name, version)
        .first<{ id: number; status: string; reservation_id: string; blob_key: string }>();
    const markFailed = (version: string) =>
      env.DB.prepare(
        `UPDATE versions SET status = 'FAILED'
         WHERE version = ?2 AND package_id = (SELECT id FROM packages WHERE name = ?1)`,
      )
        .bind(name, version)
        .run();
    return { store, name, reserve, commit, versionRow, markFailed };
  }

  it("FAILED 행은 새 reservation으로 넘겨받고 versions.id는 유지되며, 이전 reservation의 commit은 거부된다", async () => {
    const { reserve, commit, versionRow, markFailed } = setup();
    const first = await reserve("1.0.0");
    const before = await versionRow("1.0.0");
    await markFailed("1.0.0");
    const second = await reserve("1.0.0", T0, "private", "second");
    expect(second.reservationId).not.toBe(first.reservationId);
    const after = await versionRow("1.0.0");
    expect(after?.id).toBe(before?.id);
    expect(after).toMatchObject({
      status: "STAGING",
      reservation_id: second.reservationId,
      blob_key: "blobs/second.tgz",
    });
    await expect(commit("1.0.0", first.reservationId)).rejects.toMatchObject({ name: "ReservationLostError" });
    await commit("1.0.0", second.reservationId);
  });

  it("FAILED 행에 대한 commit은 ReservationLostError", async () => {
    const { reserve, commit, markFailed } = setup();
    const r = await reserve("1.0.0");
    await markFailed("1.0.0");
    await expect(commit("1.0.0", r.reservationId)).rejects.toMatchObject({ name: "ReservationLostError" });
  });

  it("STAGING 버전만 있는 패키지에 updateTag하면 PackageNotFoundError", async () => {
    const { store, name, reserve } = setup();
    await reserve("1.0.0");
    await expect(
      store.updateTag({ packageName: name, tag: "latest", version: "1.0.0", now: T0 }),
    ).rejects.toMatchObject({ name: "PackageNotFoundError" });
    await expect(store.updateTag({ packageName: name, tag: "latest", version: null, now: T0 })).rejects.toMatchObject({
      name: "PackageNotFoundError",
    });
  });

  it("이미 있는 패키지에 다른 visibility로 reserve해도 packages.visibility는 바뀌지 않는다", async () => {
    const { store, name, reserve, commit } = setup();
    await reserve("1.0.0", T0, "private");
    const second = await reserve("2.0.0", T0, "public");
    await commit("2.0.0", second.reservationId);
    expect((await store.resolvePackage(name))?.visibility).toBe("private");
  });

  it("conflict로 실패한 reserve는 기존 행을 바꾸지 않는다", async () => {
    const { reserve, versionRow } = setup();
    const first = await reserve("1.0.0", T0, "private", "first");
    const before = await versionRow("1.0.0");
    await expect(reserve("1.0.0", at(1000), "private", "other")).rejects.toMatchObject({
      name: "VersionConflictError",
    });
    const after = await versionRow("1.0.0");
    expect(after).toEqual(before);
    expect(after).toMatchObject({ reservation_id: first.reservationId, blob_key: "blobs/first.tgz" });
  });

  it("멱등 commit 재호출은 dist-tag를 다시 덮어쓰지 않는다", async () => {
    const { store, name, reserve, commit } = setup();
    const r1 = await reserve("1.0.0");
    await commit("1.0.0", r1.reservationId, ["latest"], at(1000));
    const r2 = await reserve("1.1.0", at(1000));
    await commit("1.1.0", r2.reservationId, [], at(2000));
    await store.updateTag({ packageName: name, tag: "latest", version: "1.1.0", now: at(3000) });
    await commit("1.0.0", r1.reservationId, ["latest"], at(9000));
    const pkg = await store.resolvePackage(name);
    expect(pkg?.distTags).toEqual({ latest: "1.1.0" });
    expect(pkg?.updatedAt).toEqual(at(3000));
  });
});

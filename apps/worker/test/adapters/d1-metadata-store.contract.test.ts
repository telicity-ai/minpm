import { env } from "cloudflare:workers";
import { D1MetadataStore } from "@minpm/metadata-d1";
import { metadataStoreContract } from "@minpm/protocol-tests/contract";
import { describe, expect, it } from "vitest";

metadataStoreContract("d1", () => new D1MetadataStore(env.DB));

// The worker does not depend on storage-ports directly, so errors are checked by name instead of class.
// D1-specific behavior the contract suite cannot cover. D1 state is shared across tests, so each test makes a new package name and does not clear tables.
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

  it("a FAILED row is taken over by a new reservation, versions.id is kept, and the previous reservation's commit is rejected", async () => {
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

  it("commit of a FAILED row is ReservationLostError", async () => {
    const { reserve, commit, markFailed } = setup();
    const r = await reserve("1.0.0");
    await markFailed("1.0.0");
    await expect(commit("1.0.0", r.reservationId)).rejects.toMatchObject({ name: "ReservationLostError" });
  });

  it("updateTag on a package that has only a STAGING version is PackageNotFoundError", async () => {
    const { store, name, reserve } = setup();
    await reserve("1.0.0");
    await expect(
      store.updateTag({ packageName: name, tag: "latest", version: "1.0.0", now: T0 }),
    ).rejects.toMatchObject({ name: "PackageNotFoundError" });
    await expect(store.updateTag({ packageName: name, tag: "latest", version: null, now: T0 })).rejects.toMatchObject({
      name: "PackageNotFoundError",
    });
  });

  it("reserving an existing package with a different visibility does not change packages.visibility", async () => {
    const { store, name, reserve, commit } = setup();
    await reserve("1.0.0", T0, "private");
    const second = await reserve("2.0.0", T0, "public");
    await commit("2.0.0", second.reservationId);
    expect((await store.resolvePackage(name))?.visibility).toBe("private");
  });

  it("a reserve that fails with a conflict does not change the existing row", async () => {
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

  it("an idempotent commit replay does not overwrite the dist-tag again", async () => {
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

  it("when a stale reservation's commit is rejected, dist_tags and packages.updated_at do not change", async () => {
    const { store, name, reserve, commit, versionRow } = setup();
    const published = await reserve("1.0.0");
    await commit("1.0.0", published.reservationId, ["latest"], at(1000));
    const v100 = await versionRow("1.0.0");
    const tagRows = () =>
      env.DB.prepare(
        `SELECT d.tag AS tag, d.version_id AS version_id FROM dist_tags d JOIN packages p ON p.id = d.package_id
         WHERE p.name = ?1 ORDER BY d.tag`,
      )
        .bind(name)
        .all<{ tag: string; version_id: number }>();
    const updatedAtRow = () =>
      env.DB.prepare("SELECT updated_at FROM packages WHERE name = ?1").bind(name).first<{ updated_at: number }>();
    const updatedAtBefore = await updatedAtRow();

    // A reserves 1.1.0 and the lease expires, so B takes it over. The row is STAGING and reservation_id is B's.
    const a = await reserve("1.1.0", at(2000), "private", "a");
    const b = await reserve("1.1.0", at(2000 + LEASE_MS), "private", "b");
    expect(b.reservationId).not.toBe(a.reservationId);

    await expect(commit("1.1.0", a.reservationId, ["latest", "next"], at(200_000))).rejects.toMatchObject({
      name: "ReservationLostError",
    });

    const pkg = await store.resolvePackage(name);
    expect(pkg?.distTags).toEqual({ latest: "1.0.0" });
    expect(pkg?.updatedAt).toEqual(at(1000));
    expect((await tagRows()).results).toEqual([{ tag: "latest", version_id: v100?.id }]);
    expect(await updatedAtRow()).toEqual(updatedAtBefore);
    expect(await versionRow("1.1.0")).toMatchObject({ status: "STAGING", reservation_id: b.reservationId });

    // The rejected attempt does not block B's commit.
    await commit("1.1.0", b.reservationId, ["latest"], at(300_000));
    expect((await store.resolvePackage(name))?.distTags).toEqual({ latest: "1.1.0" });
  });

  it("resolvePackage does not expose a dist-tag row that points at a version that is not AVAILABLE", async () => {
    const { store, name, reserve, commit, versionRow } = setup();
    const r1 = await reserve("1.0.0");
    await commit("1.0.0", r1.reservationId, ["latest"], at(1000));
    await reserve("2.0.0", at(2000));
    const staging = await versionRow("2.0.0");
    expect(staging?.status).toBe("STAGING");
    await env.DB.prepare(
      "INSERT INTO dist_tags (package_id, tag, version_id) SELECT id, 'beta', ?2 FROM packages WHERE name = ?1",
    )
      .bind(name, staging?.id)
      .run();

    const pkg = await store.resolvePackage(name);
    expect(pkg?.distTags).toEqual({ latest: "1.0.0" });
    expect(pkg?.versions.map((v) => v.version)).toEqual(["1.0.0"]);
  });
});

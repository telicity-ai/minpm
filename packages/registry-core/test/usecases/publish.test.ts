import type { BlobAttrs, BlobHead, BlobStore, PutResult } from "@minpm/storage-ports";
import { ReservationLostError } from "@minpm/storage-ports";
import { describe, expect, it } from "vitest";
import { RegistryError } from "../../src/domain/errors.ts";
import { STAGING_LEASE_MS } from "../../src/domain/limits.ts";
import { blobKeyForIntegrity } from "../../src/domain/publish-payload.ts";
import type { RegistryDeps } from "../../src/usecases/deps.ts";
import { publish } from "../../src/usecases/publish.ts";
import { buildPublishBody, buildTarball, sha1Hex, sha512Integrity } from "../publish-fixture.ts";
import { createMemoryDeps, pkgName } from "../support.ts";

const pkg = pkgName("@acme/ui");
const T0 = new Date("2026-01-01T00:00:00.000Z");

async function request(version = "1.0.0", extra: { content?: string; distTags?: Record<string, string> } = {}) {
  const tarball = await buildTarball([{ path: "package/package.json", content: extra.content ?? "{}" }]);
  const body = await buildPublishBody({ name: "@acme/ui", version, tarball, distTags: extra.distTags });
  return { tarball, input: { pkg, body } };
}

/** MetadataStore with some methods of the in-memory store (the class instance) replaced. */
function wrap(base: RegistryDeps, override: Partial<RegistryDeps["metadata"]>): RegistryDeps["metadata"] {
  const m = base.metadata;
  return {
    reserveVersion: (i) => m.reserveVersion(i),
    commitVersion: (i) => m.commitVersion(i),
    resolvePackage: (n) => m.resolvePackage(n),
    resolveVersion: (n, v) => m.resolveVersion(n, v),
    updateTag: (i) => m.updateTag(i),
    ...override,
  };
}

async function status(promise: Promise<unknown>): Promise<number | unknown> {
  return promise.then(
    () => 200,
    (e: unknown) => (e instanceof RegistryError ? e.status : e),
  );
}

describe("publish", () => {
  it("on success the version is AVAILABLE and visible via resolve and blob head", async () => {
    const deps = createMemoryDeps();
    const { tarball, input } = await request();
    await expect(publish(deps, input)).resolves.toEqual({
      packageName: "@acme/ui",
      version: "1.0.0",
      distTags: ["latest"],
    });

    const integrity = await sha512Integrity(tarball);
    const key = blobKeyForIntegrity(integrity);
    const metadata = await deps.metadata.resolvePackage("@acme/ui");
    expect(metadata?.visibility).toBe("private");
    expect(metadata?.distTags).toEqual({ latest: "1.0.0" });
    const record = await deps.metadata.resolveVersion("@acme/ui", "1.0.0");
    expect(record?.blob).toEqual({ key, integrity, shasum: await sha1Hex(tarball), sizeBytes: tarball.byteLength });
    expect(record?.manifest).toEqual({ name: "@acme/ui", version: "1.0.0", description: "fixture" });
    expect(record?.manifest).not.toHaveProperty("dist");
    expect(await deps.blobs.head(key)).toMatchObject({ sizeBytes: tarball.byteLength, integrity });
  });

  it("--tag next moves only that tag", async () => {
    const deps = createMemoryDeps();
    const { input } = await request("1.0.0", { distTags: { next: "1.0.0" } });
    await publish(deps, input);
    expect((await deps.metadata.resolvePackage("@acme/ui"))?.distTags).toEqual({ next: "1.0.0" });
  });

  it("publishing the same version again is 409 and the original is unchanged", async () => {
    const deps = createMemoryDeps();
    const first = await request("1.0.0", { content: '{"a":1}' });
    await publish(deps, first.input);
    const before = await deps.metadata.resolveVersion("@acme/ui", "1.0.0");

    const second = await request("1.0.0", { content: '{"a":2}' });
    expect(await status(publish(deps, second.input))).toBe(409);
    expect(await deps.metadata.resolveVersion("@acme/ui", "1.0.0")).toEqual(before);
    const otherKey = blobKeyForIntegrity(await sha512Integrity(second.tarball));
    expect(await deps.blobs.head(otherKey)).toBeNull();
  });

  it("when validation fails neither a blob nor a version remains", async () => {
    const deps = createMemoryDeps();
    const { tarball, input } = await request();
    const bad = { ...input, body: { ...(input.body as object), name: "@acme/other" } };
    expect(await status(publish(deps, bad))).toBe(400);
    expect(await deps.metadata.resolvePackage("@acme/ui")).toBeNull();
    expect(await deps.blobs.head(blobKeyForIntegrity(await sha512Integrity(tarball)))).toBeNull();
  });

  it("409 when a STAGING lease is still valid", async () => {
    let now = T0;
    const deps = createMemoryDeps(() => now);
    const { tarball, input } = await request();
    await deps.metadata.reserveVersion({
      packageName: "@acme/ui",
      version: "1.0.0",
      visibility: "private",
      manifest: {},
      blob: { key: "k", integrity: await sha512Integrity(tarball), shasum: "0".repeat(40), sizeBytes: 1 },
      now: T0,
      leaseMs: STAGING_LEASE_MS,
    });
    now = new Date(T0.getTime() + STAGING_LEASE_MS - 1);
    expect(await status(publish(deps, input))).toBe(409);
  });

  it("an expired STAGING lease is taken over and published", async () => {
    let now = T0;
    const deps = createMemoryDeps(() => now);
    const { tarball, input } = await request();
    await deps.metadata.reserveVersion({
      packageName: "@acme/ui",
      version: "1.0.0",
      visibility: "private",
      manifest: { stale: true },
      blob: { key: "k", integrity: await sha512Integrity(tarball), shasum: "0".repeat(40), sizeBytes: 1 },
      now: T0,
      leaseMs: STAGING_LEASE_MS,
    });
    now = new Date(T0.getTime() + STAGING_LEASE_MS);
    await publish(deps, input);
    const record = await deps.metadata.resolveVersion("@acme/ui", "1.0.0");
    expect(record?.manifest).not.toHaveProperty("stale");
    expect(record?.blob.sizeBytes).toBe(tarball.byteLength);
  });

  it("succeeds when a blob with the same contents already exists", async () => {
    const deps = createMemoryDeps();
    const { tarball, input } = await request();
    const integrity = await sha512Integrity(tarball);
    await deps.blobs.putIfAbsent(blobKeyForIntegrity(integrity), tarball, { integrity, sizeBytes: tarball.byteLength });
    await expect(publish(deps, input)).resolves.toMatchObject({ version: "1.0.0" });
    expect(await deps.metadata.resolveVersion("@acme/ui", "1.0.0")).not.toBeNull();
  });

  describe("storage errors", () => {
    function depsWithBlobs(blobs: BlobStore): RegistryDeps {
      return { ...createMemoryDeps(), blobs };
    }
    function fakeBlobs(head: Partial<BlobHead>): BlobStore {
      const base = (key: string, size: number): BlobHead => ({
        key,
        sizeBytes: size,
        etag: "e",
        integrity: null,
        uploadedAt: T0,
        ...head,
      });
      return {
        async putIfAbsent(key: string, body: Uint8Array, _attrs: BlobAttrs): Promise<PutResult> {
          return { status: "exists", head: base(key, head.sizeBytes ?? body.byteLength) };
        },
        async get() {
          return null;
        },
        async head() {
          return null;
        },
        async delete() {},
      };
    }

    it.each([
      ["size differs", { sizeBytes: 1, integrity: "x" }],
      ["integrity differs", { integrity: "sha512-other" }],
      ["integrity is not recorded", { integrity: null }],
    ])("exists but head %s: 500, STAGING kept", async (_label, head) => {
      const { input } = await request();
      const deps = depsWithBlobs(fakeBlobs(head));
      expect(await status(publish(deps, input))).toBe(500);
      // It was not committed, so reads do not see it, and the same version is 409 until the lease ends.
      expect(await deps.metadata.resolveVersion("@acme/ui", "1.0.0")).toBeNull();
      expect(await status(publish(deps, input))).toBe(409);
    });

    it("a putIfAbsent error is rethrown and STAGING is left in place", async () => {
      const failure = new Error("r2 down");
      const blobs: BlobStore = {
        ...fakeBlobs({}),
        async putIfAbsent() {
          throw failure;
        },
      };
      const deps = depsWithBlobs(blobs);
      const { input } = await request();
      await expect(publish(deps, input)).rejects.toBe(failure);
      expect(await deps.metadata.resolveVersion("@acme/ui", "1.0.0")).toBeNull();
    });

    it("ReservationLostError from commit is 409", async () => {
      const base = createMemoryDeps();
      const deps: RegistryDeps = {
        ...base,
        metadata: {
          reserveVersion: (i) => base.metadata.reserveVersion(i),
          commitVersion: async (i) => {
            throw new ReservationLostError(i.reservationId);
          },
          resolvePackage: (n) => base.metadata.resolvePackage(n),
          resolveVersion: (n, v) => base.metadata.resolveVersion(n, v),
          updateTag: (i) => base.metadata.updateTag(i),
        },
      };
      const { input } = await request();
      expect(await status(publish(deps, input))).toBe(409);
    });

    it("other errors from commit are rethrown", async () => {
      const base = createMemoryDeps();
      const failure = new Error("d1 down");
      const deps: RegistryDeps = {
        ...base,
        metadata: wrap(base, { commitVersion: async () => Promise.reject(failure) }),
      };
      const { input } = await request();
      await expect(publish(deps, input)).rejects.toBe(failure);
    });

    it("errors from reserve other than VersionConflictError are rethrown", async () => {
      const base = createMemoryDeps();
      const failure = new Error("d1 down");
      const deps: RegistryDeps = {
        ...base,
        metadata: wrap(base, { reserveVersion: async () => Promise.reject(failure) }),
      };
      const { input } = await request();
      await expect(publish(deps, input)).rejects.toBe(failure);
    });
  });
});

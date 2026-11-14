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

/** in-memory 저장소(클래스 인스턴스)의 메서드 일부를 바꾼 MetadataStore. */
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
  it("성공하면 AVAILABLE이 되고 resolve·blob head로 보인다", async () => {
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

  it("--tag next는 그 태그만 옮긴다", async () => {
    const deps = createMemoryDeps();
    const { input } = await request("1.0.0", { distTags: { next: "1.0.0" } });
    await publish(deps, input);
    expect((await deps.metadata.resolvePackage("@acme/ui"))?.distTags).toEqual({ next: "1.0.0" });
  });

  it("같은 버전을 다시 게시하면 409이고 원본은 그대로다", async () => {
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

  it("검증에 실패하면 blob도 버전도 남지 않는다", async () => {
    const deps = createMemoryDeps();
    const { tarball, input } = await request();
    const bad = { ...input, body: { ...(input.body as object), name: "@acme/other" } };
    expect(await status(publish(deps, bad))).toBe(400);
    expect(await deps.metadata.resolvePackage("@acme/ui")).toBeNull();
    expect(await deps.blobs.head(blobKeyForIntegrity(await sha512Integrity(tarball)))).toBeNull();
  });

  it("임대가 유효한 STAGING이 있으면 409", async () => {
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

  it("임대가 만료된 STAGING은 넘겨받아 게시한다", async () => {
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

  it("같은 내용의 blob이 이미 있으면(exists) 성공한다", async () => {
    const deps = createMemoryDeps();
    const { tarball, input } = await request();
    const integrity = await sha512Integrity(tarball);
    await deps.blobs.putIfAbsent(blobKeyForIntegrity(integrity), tarball, { integrity, sizeBytes: tarball.byteLength });
    await expect(publish(deps, input)).resolves.toMatchObject({ version: "1.0.0" });
    expect(await deps.metadata.resolveVersion("@acme/ui", "1.0.0")).not.toBeNull();
  });

  describe("저장소 오류", () => {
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
      ["크기가 다르다", { sizeBytes: 1, integrity: "x" }],
      ["integrity가 다르다", { integrity: "sha512-other" }],
      ["integrity 기록이 없다", { integrity: null }],
    ])("exists인데 head가 %s: 500, STAGING 유지", async (_label, head) => {
      const { input } = await request();
      const deps = depsWithBlobs(fakeBlobs(head));
      expect(await status(publish(deps, input))).toBe(500);
      // 커밋되지 않았으므로 조회에는 보이지 않고, 같은 버전은 임대가 끝날 때까지 409다.
      expect(await deps.metadata.resolveVersion("@acme/ui", "1.0.0")).toBeNull();
      expect(await status(publish(deps, input))).toBe(409);
    });

    it("putIfAbsent 오류는 그대로 던지고 STAGING을 남긴다", async () => {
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

    it("commit의 ReservationLostError는 409", async () => {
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

    it("commit의 다른 오류는 그대로 던진다", async () => {
      const base = createMemoryDeps();
      const failure = new Error("d1 down");
      const deps: RegistryDeps = {
        ...base,
        metadata: wrap(base, { commitVersion: async () => Promise.reject(failure) }),
      };
      const { input } = await request();
      await expect(publish(deps, input)).rejects.toBe(failure);
    });

    it("reserve의 VersionConflictError 외 오류는 그대로 던진다", async () => {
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

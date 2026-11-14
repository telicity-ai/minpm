import { sha512Sri } from "@minpm/protocol-tests/memory";
import { describe, expect, it } from "vitest";
import { RegistryError } from "../../src/domain/errors.ts";
import type { AbbreviatedPackument, Packument } from "../../src/domain/packument.ts";
import type { RegistryDeps } from "../../src/usecases/deps.ts";
import { getPackument, getTarball, getVersionManifest } from "../../src/usecases/resolve.ts";
import { createMemoryDeps, pkgName } from "../support.ts";

const REGISTRY = new URL("https://registry.test/");
const T0 = new Date("2026-01-01T00:00:00.000Z");
const ui = pkgName("@acme/ui");

interface SeedOptions {
  name?: string;
  version: string;
  body?: string;
  manifest?: Record<string, unknown>;
  now?: Date;
  tags?: string[];
  /** true면 reserve만 하고 commit하지 않는다 (STAGING). */
  staging?: boolean;
  /** true면 blob을 저장하지 않는다 (메타데이터에만 있다). */
  skipBlob?: boolean;
}

async function sha1Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-1", bytes as Uint8Array<ArrayBuffer>));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** 포트 공개 메서드만으로 버전을 심는다. FAILED 상태는 in-memory 포트에 만드는 공개 메서드가 없어(M3) 테스트하지 않는다. */
async function seed(deps: RegistryDeps, options: SeedOptions) {
  const name = options.name ?? "@acme/ui";
  const bytes = new TextEncoder().encode(options.body ?? `tarball-${name}-${options.version}`);
  const integrity = await sha512Sri(bytes);
  const shasum = await sha1Hex(bytes);
  const key = `blobs/sha512/${options.version}-${name.replace(/\W/g, "_")}.tgz`;
  const now = options.now ?? T0;
  const reservation = await deps.metadata.reserveVersion({
    packageName: name,
    version: options.version,
    visibility: "private",
    manifest: options.manifest ?? { name, version: options.version },
    blob: { key, integrity, shasum, sizeBytes: bytes.byteLength },
    now,
    leaseMs: 60_000,
  });
  if (!options.skipBlob) {
    await deps.blobs.putIfAbsent(key, bytes, { integrity, sizeBytes: bytes.byteLength });
  }
  if (!options.staging) {
    await deps.metadata.commitVersion({
      reservationId: reservation.reservationId,
      packageName: name,
      version: options.version,
      distTags: options.tags ?? ["latest"],
      now,
    });
  }
  return { bytes, integrity, shasum, key };
}

async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(stream).text();
}

describe("getPackument", () => {
  it("전체 packument: dist 세 필드, time, dist-tags, 버전 순서, manifest의 다른 필드를 담는다", async () => {
    const deps = createMemoryDeps();
    const a = await seed(deps, {
      version: "1.0.0",
      now: new Date("2026-01-01T00:00:00.000Z"),
      manifest: {
        name: "@acme/ui",
        version: "1.0.0",
        description: "ui kit",
        scripts: { build: "tsc" },
        dist: { tarball: "https://evil.example/x.tgz", shasum: "bad" },
      },
    });
    await seed(deps, { version: "1.1.0", now: new Date("2026-02-01T00:00:00.000Z"), tags: ["latest", "next"] });

    const result = await getPackument(deps, { pkg: ui, format: "full", registryUrl: REGISTRY });
    const doc = result?.document as Packument;
    expect(doc.name).toBe("@acme/ui");
    expect(doc["dist-tags"]).toEqual({ latest: "1.1.0", next: "1.1.0" });
    expect(Object.keys(doc.versions)).toEqual(["1.0.0", "1.1.0"]);
    expect(doc.versions["1.0.0"]).toEqual({
      name: "@acme/ui",
      version: "1.0.0",
      description: "ui kit",
      scripts: { build: "tsc" },
      dist: {
        integrity: a.integrity,
        shasum: a.shasum,
        tarball: "https://registry.test/@acme/ui/-/ui-1.0.0.tgz",
      },
    });
    expect(doc.time).toEqual({
      created: "2026-01-01T00:00:00.000Z",
      modified: "2026-02-01T00:00:00.000Z",
      "1.0.0": "2026-01-01T00:00:00.000Z",
      "1.1.0": "2026-02-01T00:00:00.000Z",
    });
    expect(result?.lastModified).toEqual(new Date("2026-02-01T00:00:00.000Z"));
  });

  it("dist.tarball은 하위 경로가 있는 registryUrl 기준이다", async () => {
    const deps = createMemoryDeps();
    await seed(deps, { version: "1.0.0" });
    const registryUrl = new URL("https://example.com/registry/");
    const doc = (await getPackument(deps, { pkg: ui, format: "full", registryUrl }))?.document as Packument;
    expect(doc.versions["1.0.0"]?.dist.tarball).toBe("https://example.com/registry/@acme/ui/-/ui-1.0.0.tgz");
  });

  it("unscoped 패키지의 tarball URL", async () => {
    const deps = createMemoryDeps();
    await seed(deps, { name: "left-pad", version: "2.0.0" });
    const result = await getPackument(deps, {
      pkg: pkgName("left-pad"),
      format: "full",
      registryUrl: REGISTRY,
    });
    const doc = result?.document as Packument;
    expect(doc.versions["2.0.0"]?.dist.tarball).toBe("https://registry.test/left-pad/-/left-pad-2.0.0.tgz");
  });

  it("축약 packument: 설치에 필요한 필드만 남기고 modified를 둔다", async () => {
    const deps = createMemoryDeps();
    await seed(deps, {
      version: "1.0.0",
      manifest: {
        name: "@acme/ui",
        version: "1.0.0",
        description: "빠져야 함",
        readme: "빠져야 함",
        scripts: { build: "tsc", postinstall: "node setup.js" },
        dependencies: { a: "^1.0.0" },
        peerDependencies: { react: "*" },
        bin: { ui: "cli.js" },
        engines: { node: ">=20" },
        deprecated: "old",
      },
    });
    await seed(deps, {
      version: "1.1.0",
      now: new Date("2026-02-01T00:00:00.000Z"),
      manifest: { name: "@acme/ui", version: "1.1.0", scripts: { build: "tsc" } },
    });

    const doc = (await getPackument(deps, { pkg: ui, format: "abbreviated", registryUrl: REGISTRY }))
      ?.document as AbbreviatedPackument;
    expect(Object.keys(doc).sort()).toEqual(["dist-tags", "modified", "name", "versions"]);
    expect(doc.modified).toBe("2026-02-01T00:00:00.000Z");

    const v1 = doc.versions["1.0.0"];
    expect(v1).toMatchObject({
      name: "@acme/ui",
      version: "1.0.0",
      dependencies: { a: "^1.0.0" },
      peerDependencies: { react: "*" },
      bin: { ui: "cli.js" },
      engines: { node: ">=20" },
      deprecated: "old",
      hasInstallScript: true,
      dist: { tarball: "https://registry.test/@acme/ui/-/ui-1.0.0.tgz" },
    });
    expect(v1).not.toHaveProperty("scripts");
    expect(v1).not.toHaveProperty("description");
    expect(v1).not.toHaveProperty("readme");

    // manifest에 없는 필드는 만들지 않는다. install 스크립트가 없으면 hasInstallScript도 없다.
    const v2 = doc.versions["1.1.0"];
    expect(Object.keys(v2 ?? {}).sort()).toEqual(["dist", "name", "version"]);
  });

  it("manifest의 hasInstallScript: true는 그대로 true", async () => {
    const deps = createMemoryDeps();
    await seed(deps, { version: "1.0.0", manifest: { name: "@acme/ui", version: "1.0.0", hasInstallScript: true } });
    const doc = (await getPackument(deps, { pkg: ui, format: "abbreviated", registryUrl: REGISTRY }))
      ?.document as AbbreviatedPackument;
    expect(doc.versions["1.0.0"]?.hasInstallScript).toBe(true);
  });

  it("hasInstallScript: preinstall만, install만 있어도 true이고 없으면 키가 없다", async () => {
    const deps = createMemoryDeps();
    await seed(deps, {
      version: "1.0.0",
      manifest: { name: "@acme/ui", version: "1.0.0", scripts: { preinstall: "x" } },
    });
    await seed(deps, { version: "1.1.0", manifest: { name: "@acme/ui", version: "1.1.0", scripts: { install: "x" } } });
    await seed(deps, { version: "1.2.0", manifest: { name: "@acme/ui", version: "1.2.0", scripts: { test: "x" } } });
    const doc = (await getPackument(deps, { pkg: ui, format: "abbreviated", registryUrl: REGISTRY }))
      ?.document as AbbreviatedPackument;
    expect(doc.versions["1.0.0"]?.hasInstallScript).toBe(true);
    expect(doc.versions["1.1.0"]?.hasInstallScript).toBe(true);
    expect(doc.versions["1.2.0"]).not.toHaveProperty("hasInstallScript");
  });

  it("ETag: 같은 상태면 같고 형식·registryUrl·updatedAt이 다르면 달라지며 약한 ETag다", async () => {
    const deps = createMemoryDeps();
    await seed(deps, { version: "1.0.0" });
    const etag = async (format: "full" | "abbreviated", registryUrl = REGISTRY) =>
      (await getPackument(deps, { pkg: ui, format, registryUrl }))?.etag;

    const full = await etag("full");
    expect(full).toMatch(/^W\/"/);
    expect(await etag("full")).toBe(full);
    expect(await etag("abbreviated")).not.toBe(full);
    expect(await etag("full", new URL("https://other.test/"))).not.toBe(full);

    await seed(deps, { version: "1.1.0", now: new Date("2026-03-01T00:00:00.000Z") });
    expect(await etag("full")).not.toBe(full);
  });

  it("없는 패키지는 null", async () => {
    const deps = createMemoryDeps();
    expect(await getPackument(deps, { pkg: ui, format: "full", registryUrl: REGISTRY })).toBeNull();
  });

  it("STAGING 버전만 있는 패키지는 null", async () => {
    const deps = createMemoryDeps();
    await seed(deps, { version: "1.0.0", staging: true });
    expect(await getPackument(deps, { pkg: ui, format: "full", registryUrl: REGISTRY })).toBeNull();
  });

  it("AVAILABLE과 STAGING이 섞이면 AVAILABLE만 담는다", async () => {
    const deps = createMemoryDeps();
    await seed(deps, { version: "1.0.0" });
    await seed(deps, { version: "2.0.0", staging: true });
    const doc = (await getPackument(deps, { pkg: ui, format: "full", registryUrl: REGISTRY }))?.document as Packument;
    expect(Object.keys(doc.versions)).toEqual(["1.0.0"]);
    expect(Object.keys(doc.time)).not.toContain("2.0.0");
  });
});

describe("getVersionManifest", () => {
  it("AVAILABLE 버전의 manifest를 dist와 함께 돌려준다", async () => {
    const deps = createMemoryDeps();
    const seeded = await seed(deps, {
      version: "1.0.0",
      manifest: { name: "@acme/ui", version: "1.0.0", main: "i.js" },
    });
    expect(await getVersionManifest(deps, { pkg: ui, version: "1.0.0", registryUrl: REGISTRY })).toEqual({
      name: "@acme/ui",
      version: "1.0.0",
      main: "i.js",
      dist: {
        integrity: seeded.integrity,
        shasum: seeded.shasum,
        tarball: "https://registry.test/@acme/ui/-/ui-1.0.0.tgz",
      },
    });
  });

  it("없는 버전, STAGING 버전, dist-tag 이름은 null", async () => {
    const deps = createMemoryDeps();
    await seed(deps, { version: "1.0.0" });
    await seed(deps, { version: "2.0.0", staging: true });
    expect(await getVersionManifest(deps, { pkg: ui, version: "9.9.9", registryUrl: REGISTRY })).toBeNull();
    expect(await getVersionManifest(deps, { pkg: ui, version: "2.0.0", registryUrl: REGISTRY })).toBeNull();
    expect(await getVersionManifest(deps, { pkg: ui, version: "latest", registryUrl: REGISTRY })).toBeNull();
  });
});

describe("getTarball", () => {
  const body = "0123456789";

  it("전체 본문과 크기·etag·integrity를 돌려주고 range는 없다", async () => {
    const deps = createMemoryDeps();
    const seeded = await seed(deps, { version: "1.0.0", body });
    const result = await getTarball(deps, { pkg: ui, version: "1.0.0" });
    expect(result).not.toBeNull();
    expect(await readAll(result?.body as ReadableStream<Uint8Array>)).toBe(body);
    expect(result?.sizeBytes).toBe(10);
    expect(result?.integrity).toBe(seeded.integrity);
    expect(result?.etag).toBe((await deps.blobs.head(seeded.key))?.etag);
    expect(result).not.toHaveProperty("range");
  });

  it.each([
    ["offset+length", { offset: 2, length: 3 }, "234", { offset: 2, length: 3 }],
    ["offset만", { offset: 7 }, "789", { offset: 7, length: 3 }],
    ["suffix", { suffix: 4 }, "6789", { offset: 6, length: 4 }],
  ])("범위 요청: %s", async (_label, range, expected, resolved) => {
    const deps = createMemoryDeps();
    await seed(deps, { version: "1.0.0", body });
    const result = await getTarball(deps, { pkg: ui, version: "1.0.0", range });
    expect(await readAll(result?.body as ReadableStream<Uint8Array>)).toBe(expected);
    expect(result?.range).toEqual(resolved);
    expect(result?.sizeBytes).toBe(10);
  });

  it.each([
    ["offset이 크기 이상", { offset: 10 }],
    ["length 0", { offset: 0, length: 0 }],
    ["suffix 0", { suffix: 0 }],
  ])("만족 불가 범위는 416 RegistryError: %s", async (_label, range) => {
    const deps = createMemoryDeps();
    await seed(deps, { version: "1.0.0", body });
    const error = await getTarball(deps, { pkg: ui, version: "1.0.0", range }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RegistryError);
    expect((error as RegistryError).status).toBe(416);
  });

  it("없는 버전과 STAGING 버전은 null", async () => {
    const deps = createMemoryDeps();
    await seed(deps, { version: "2.0.0", staging: true });
    expect(await getTarball(deps, { pkg: ui, version: "9.9.9" })).toBeNull();
    expect(await getTarball(deps, { pkg: ui, version: "2.0.0" })).toBeNull();
  });

  it("메타데이터에는 있는데 blob이 없으면 RegistryError가 아닌 오류로 reject한다", async () => {
    const deps = createMemoryDeps();
    await seed(deps, { version: "1.0.0", skipBlob: true });
    const error = await getTarball(deps, { pkg: ui, version: "1.0.0" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(RegistryError);
  });
});

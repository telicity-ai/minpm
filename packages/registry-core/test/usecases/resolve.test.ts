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
  /** When true, only reserve and do not commit (STAGING). */
  staging?: boolean;
  /** When true, do not store the blob (it exists only in metadata). */
  skipBlob?: boolean;
}

async function sha1Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-1", bytes as Uint8Array<ArrayBuffer>));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Seeds a version using only public port methods. FAILED is not tested because the in-memory ports have no public method that creates it (M3). */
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
  it("full packument: includes the three dist fields, time, dist-tags, version order, and the manifest's other fields", async () => {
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

  it("dist.tarball is relative to a registryUrl that has a subpath", async () => {
    const deps = createMemoryDeps();
    await seed(deps, { version: "1.0.0" });
    const registryUrl = new URL("https://example.com/registry/");
    const doc = (await getPackument(deps, { pkg: ui, format: "full", registryUrl }))?.document as Packument;
    expect(doc.versions["1.0.0"]?.dist.tarball).toBe("https://example.com/registry/@acme/ui/-/ui-1.0.0.tgz");
  });

  it("tarball URL of an unscoped package", async () => {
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

  it("abbreviated packument: keeps only the fields needed to install, and sets modified", async () => {
    const deps = createMemoryDeps();
    await seed(deps, {
      version: "1.0.0",
      manifest: {
        name: "@acme/ui",
        version: "1.0.0",
        description: "must be omitted",
        readme: "must be omitted",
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

    // Fields absent from the manifest are not invented. Without an install script, hasInstallScript is absent too.
    const v2 = doc.versions["1.1.0"];
    expect(Object.keys(v2 ?? {}).sort()).toEqual(["dist", "name", "version"]);
  });

  it("hasInstallScript: true on the manifest stays true", async () => {
    const deps = createMemoryDeps();
    await seed(deps, { version: "1.0.0", manifest: { name: "@acme/ui", version: "1.0.0", hasInstallScript: true } });
    const doc = (await getPackument(deps, { pkg: ui, format: "abbreviated", registryUrl: REGISTRY }))
      ?.document as AbbreviatedPackument;
    expect(doc.versions["1.0.0"]?.hasInstallScript).toBe(true);
  });

  it("hasInstallScript is true for preinstall alone or install alone, and the key is absent otherwise", async () => {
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

  it("ETag: equal for the same state, different when format, registryUrl, or updatedAt differs, and weak", async () => {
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

  it("a missing package is null", async () => {
    const deps = createMemoryDeps();
    expect(await getPackument(deps, { pkg: ui, format: "full", registryUrl: REGISTRY })).toBeNull();
  });

  it("a package with only a STAGING version is null", async () => {
    const deps = createMemoryDeps();
    await seed(deps, { version: "1.0.0", staging: true });
    expect(await getPackument(deps, { pkg: ui, format: "full", registryUrl: REGISTRY })).toBeNull();
  });

  it("when AVAILABLE and STAGING are mixed, only AVAILABLE is included", async () => {
    const deps = createMemoryDeps();
    await seed(deps, { version: "1.0.0" });
    await seed(deps, { version: "2.0.0", staging: true });
    const doc = (await getPackument(deps, { pkg: ui, format: "full", registryUrl: REGISTRY }))?.document as Packument;
    expect(Object.keys(doc.versions)).toEqual(["1.0.0"]);
    expect(Object.keys(doc.time)).not.toContain("2.0.0");
  });
});

describe("getVersionManifest", () => {
  it("returns an AVAILABLE version's manifest together with dist", async () => {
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

  it("a missing version, a STAGING version, and a dist-tag name are null", async () => {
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

  it("returns the full body, size, etag, and integrity, and has no range", async () => {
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
    ["offset only", { offset: 7 }, "789", { offset: 7, length: 3 }],
    ["suffix", { suffix: 4 }, "6789", { offset: 6, length: 4 }],
  ])("range request: %s", async (_label, range, expected, resolved) => {
    const deps = createMemoryDeps();
    await seed(deps, { version: "1.0.0", body });
    const result = await getTarball(deps, { pkg: ui, version: "1.0.0", range });
    expect(await readAll(result?.body as ReadableStream<Uint8Array>)).toBe(expected);
    expect(result?.range).toEqual(resolved);
    expect(result?.sizeBytes).toBe(10);
  });

  it.each([
    ["offset at or past the size", { offset: 10 }],
    ["length 0", { offset: 0, length: 0 }],
    ["suffix 0", { suffix: 0 }],
  ])("an unsatisfiable range is 416 RegistryError: %s", async (_label, range) => {
    const deps = createMemoryDeps();
    await seed(deps, { version: "1.0.0", body });
    const error = await getTarball(deps, { pkg: ui, version: "1.0.0", range }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RegistryError);
    expect((error as RegistryError).status).toBe(416);
  });

  it("a missing version and a STAGING version are null", async () => {
    const deps = createMemoryDeps();
    await seed(deps, { version: "2.0.0", staging: true });
    expect(await getTarball(deps, { pkg: ui, version: "9.9.9" })).toBeNull();
    expect(await getTarball(deps, { pkg: ui, version: "2.0.0" })).toBeNull();
  });

  it("rejects with an error that is not a RegistryError when metadata exists but the blob does not", async () => {
    const deps = createMemoryDeps();
    await seed(deps, { version: "1.0.0", skipBlob: true });
    const error = await getTarball(deps, { pkg: ui, version: "1.0.0" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(RegistryError);
  });
});

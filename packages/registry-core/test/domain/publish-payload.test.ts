import { describe, expect, it } from "vitest";
import { RegistryError } from "../../src/domain/errors.ts";
import { blobKeyForIntegrity, validatePublishPayload } from "../../src/domain/publish-payload.ts";
import {
  buildBombTarball,
  buildPublishBody,
  buildTarball,
  concatBytes,
  fileBlocks,
  fixChecksum,
  gzip,
  longNameBlocks,
  paxEntry,
  paxFillerEntry,
  sha1Hex,
  sha512Integrity,
  type TarEntry,
  tarBytes,
  tarHeader,
  toBase64,
} from "../publish-fixture.ts";
import { pkgName } from "../support.ts";

const scoped = pkgName("@acme/ui");
const plain = pkgName("left-pad");

async function rejects(promise: Promise<unknown>, status: number, message?: RegExp): Promise<void> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(RegistryError);
  expect((error as RegistryError).status).toBe(status);
  if (message) {
    expect((error as RegistryError).message).toMatch(message);
  }
}

async function bodyWithEntries(entries: TarEntry[]) {
  return buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball: await buildTarball(entries) });
}

describe("validatePublishPayload: valid", () => {
  it("scoped package, npm client filename", async () => {
    const tarball = await buildTarball();
    const result = await validatePublishPayload(
      scoped,
      await buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball }),
    );
    expect(result.version).toBe("1.0.0");
    expect(result.tarball).toEqual(tarball);
    expect(result.integrity).toBe(await sha512Integrity(tarball));
    expect(result.shasum).toBe(await sha1Hex(tarball));
    expect(result.distTags).toEqual(["latest"]);
  });

  it("scoped package, tarballFilename-shaped filename", async () => {
    const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", attachmentName: "ui-1.0.0.tgz" });
    await expect(validatePublishPayload(scoped, body)).resolves.toMatchObject({ version: "1.0.0" });
  });

  it("unscoped package, prerelease version", async () => {
    const body = await buildPublishBody({ name: "left-pad", version: "1.0.0-beta.1+build" });
    await expect(validatePublishPayload(plain, body)).resolves.toMatchObject({ version: "1.0.0-beta.1+build" });
  });

  it("uses computed values when dist-tags, dist, and length are absent", async () => {
    const tarball = await buildTarball();
    const body = await buildPublishBody({
      name: "left-pad",
      version: "1.0.0",
      tarball,
      distTags: null,
      attachment: { length: undefined },
    });
    delete (body.versions as Record<string, Record<string, unknown>>)["1.0.0"]?.dist;
    const result = await validatePublishPayload(plain, body);
    expect(result.integrity).toBe(await sha512Integrity(tarball));
    expect(result.distTags).toEqual(["latest"]);
  });

  it("drops dist from the manifest entirely and leaves the rest unchanged", async () => {
    const body = await buildPublishBody({
      name: "@acme/ui",
      version: "1.0.0",
      manifest: { dependencies: { a: "^1.0.0" }, readme: "hi" },
    });
    const { manifest } = await validatePublishPayload(scoped, body);
    expect(manifest).toEqual({
      name: "@acme/ui",
      version: "1.0.0",
      description: "fixture",
      dependencies: { a: "^1.0.0" },
      readme: "hi",
    });
    expect("dist" in manifest).toBe(false);
  });

  it("accepts a directory entry, a pax path, and a GNU long name", async () => {
    const longPath = `package/${"d/".repeat(60)}file.js`;
    const body = await bodyWithEntries([
      { path: "package/", type: "dir" },
      { path: "package/a.js", content: "a", pax: { path: "package/b.js", mtime: "1.5" } },
      { path: "package/short", content: "c", longName: longPath },
    ]);
    await expect(validatePublishPayload(scoped, body)).resolves.toBeDefined();
  });

  it("ignores the access field", async () => {
    const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", body: { access: "public" } });
    await expect(validatePublishPayload(scoped, body)).resolves.toBeDefined();
  });
});

describe("validatePublishPayload: body validation", () => {
  const ok = () => buildPublishBody({ name: "@acme/ui", version: "1.0.0" });

  it.each([null, [], "text", 1])("400 when the body is not an object: %j", async (body) => {
    await rejects(validatePublishPayload(scoped, body), 400);
  });

  it("400 when the body name differs from the path name", async () => {
    await rejects(
      validatePublishPayload(scoped, await buildPublishBody({ name: "@acme/other", version: "1.0.0" })),
      400,
    );
    await rejects(validatePublishPayload(scoped, { ...(await ok()), name: 1 }), 400);
  });

  it("400 when there are two versions", async () => {
    const body = await ok();
    (body.versions as Record<string, unknown>)["1.0.1"] = { name: "@acme/ui", version: "1.0.1" };
    await rejects(validatePublishPayload(scoped, body), 400, /exactly one version/);
  });

  it("400 when there is no version", async () => {
    await rejects(validatePublishPayload(scoped, { ...(await ok()), versions: {} }), 400);
    await rejects(validatePublishPayload(scoped, { ...(await ok()), versions: [] }), 400);
  });

  it.each(["v1.0.0", "1.0", "latest", "01.0.0"])("invalid SemVer %s is 400", async (version) => {
    await rejects(validatePublishPayload(scoped, await buildPublishBody({ name: "@acme/ui", version })), 400, /semver/);
  });

  it("400 when the version manifest's name or version disagrees", async () => {
    await rejects(
      validatePublishPayload(
        scoped,
        await buildPublishBody({ name: "@acme/ui", version: "1.0.0", manifest: { name: "@acme/x" } }),
      ),
      400,
    );
    await rejects(
      validatePublishPayload(
        scoped,
        await buildPublishBody({ name: "@acme/ui", version: "1.0.0", manifest: { version: "1.0.1" } }),
      ),
      400,
    );
    await rejects(validatePublishPayload(scoped, { ...(await ok()), versions: { "1.0.0": "x" } }), 400);
  });

  it("400 when there are 0 or 2 attachments", async () => {
    await rejects(validatePublishPayload(scoped, { ...(await ok()), _attachments: {} }), 400, /exactly one attachment/);
    await rejects(validatePublishPayload(scoped, { ...(await ok()), _attachments: undefined }), 400);
    const body = await ok();
    const attachments = body._attachments as Record<string, unknown>;
    attachments["ui-1.0.0.tgz"] = attachments["@acme/ui-1.0.0.tgz"];
    await rejects(validatePublishPayload(scoped, body), 400, /exactly one attachment/);
  });

  it("400 when the attachment filename does not match", async () => {
    await rejects(
      validatePublishPayload(
        scoped,
        await buildPublishBody({ name: "@acme/ui", version: "1.0.0", attachmentName: "ui-1.0.1.tgz" }),
      ),
      400,
      /file name/,
    );
  });

  it("400 when attachment data is not a string", async () => {
    await rejects(
      validatePublishPayload(
        scoped,
        await buildPublishBody({ name: "@acme/ui", version: "1.0.0", attachment: { data: 1 } }),
      ),
      400,
    );
  });

  it.each(["abc", "@@@@", "AAAA====", "AA=A"])("invalid base64 %j is 400", async (data) => {
    const body = await buildPublishBody({
      name: "@acme/ui",
      version: "1.0.0",
      attachment: { data, length: undefined },
    });
    await rejects(validatePublishPayload(scoped, body), 400, /base64/);
  });

  it("400 when length differs from the decoded size", async () => {
    const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", attachment: { length: 1 } });
    await rejects(validatePublishPayload(scoped, body), 400, /length/);
  });

  it("an empty tarball is 400", async () => {
    const body = await buildPublishBody({
      name: "@acme/ui",
      version: "1.0.0",
      tarball: new Uint8Array(0),
    });
    await rejects(validatePublishPayload(scoped, body), 400, /empty/);
  });

  it("over 8 MiB is 413 before decode", async () => {
    // It must be rejected before decode, so mixed-in characters that are not valid base64 must still yield 413.
    const oversized = "@".repeat(Math.ceil(((8 * 1024 * 1024 + 1) * 4) / 3 / 4) * 4);
    const body = await buildPublishBody({
      name: "@acme/ui",
      version: "1.0.0",
      attachment: { data: oversized, length: undefined },
    });
    await rejects(validatePublishPayload(scoped, body), 413);
  });

  it("exactly 8 MiB passes the size check (400 from the gzip check)", async () => {
    const body = await buildPublishBody({
      name: "@acme/ui",
      version: "1.0.0",
      tarball: new Uint8Array(8 * 1024 * 1024),
    });
    await rejects(validatePublishPayload(scoped, body), 400, /gzip/);
  });
});

describe("validatePublishPayload: hashes", () => {
  it("400 when dist.integrity differs", async () => {
    const other = await sha512Integrity(new Uint8Array([1]));
    const body = await buildPublishBody({
      name: "@acme/ui",
      version: "1.0.0",
      manifest: { dist: { integrity: other } },
    });
    await rejects(validatePublishPayload(scoped, body), 400, /integrity/);
  });

  it("400 when dist.shasum differs; uppercase hex is treated as the same value", async () => {
    const tarball = await buildTarball();
    const bad = await buildPublishBody({
      name: "@acme/ui",
      version: "1.0.0",
      tarball,
      manifest: { dist: { shasum: "0".repeat(40) } },
    });
    await rejects(validatePublishPayload(scoped, bad), 400, /shasum/);

    const upper = await buildPublishBody({
      name: "@acme/ui",
      version: "1.0.0",
      tarball,
      manifest: { dist: { shasum: (await sha1Hex(tarball)).toUpperCase() } },
    });
    await expect(validatePublishPayload(scoped, upper)).resolves.toBeDefined();
  });

  it("400 when dist is not an object", async () => {
    const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", manifest: { dist: "x" } });
    await rejects(validatePublishPayload(scoped, body), 400, /dist/);
  });
});

describe("validatePublishPayload: gzip·tar", () => {
  it("400 when it is not gzip", async () => {
    const body = await buildPublishBody({
      name: "@acme/ui",
      version: "1.0.0",
      tarball: tarBytes([{ path: "package/a", content: "a" }]),
    });
    await rejects(validatePublishPayload(scoped, body), 400, /gzip/);
  });

  it("400 when only the gzip magic matches and the data is corrupt", async () => {
    const good = await buildTarball();
    const broken = good.slice(0, good.length - 12);
    await rejects(
      validatePublishPayload(scoped, await buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball: broken })),
      400,
    );
    const garbage = new Uint8Array([0x1f, 0x8b, 8, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    await rejects(
      validatePublishPayload(scoped, await buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball: garbage })),
      400,
    );
  });

  it("a truncated tar (body short, not on a 512 boundary) is 400", async () => {
    const tar = tarBytes([{ path: "package/a", content: "x".repeat(2000) }]);
    for (const length of [512 + 100, 512 + 1024, 300]) {
      const body = await buildPublishBody({
        name: "@acme/ui",
        version: "1.0.0",
        tarball: await gzip(tar.slice(0, length)),
      });
      await rejects(validatePublishPayload(scoped, body), 400, /truncated/);
    }
  });

  it("400 when there is no file entry", async () => {
    await rejects(
      validatePublishPayload(scoped, await bodyWithEntries([{ path: "package/", type: "dir" }])),
      400,
      /no files/,
    );
    const empty = await buildPublishBody({
      name: "@acme/ui",
      version: "1.0.0",
      tarball: await gzip(new Uint8Array(1024)),
    });
    await rejects(validatePublishPayload(scoped, empty), 400, /no files/);
  });

  it("a header with a wrong checksum is 400", async () => {
    const tar = tarBytes([{ path: "package/a", content: "a" }]);
    tar[0] = (tar[0] as number) ^ 1;
    const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball: await gzip(tar) });
    await rejects(validatePublishPayload(scoped, body), 400, /header/);
  });

  it("an unreadable size (base-256) is 400", async () => {
    const header = tarHeader("package/a", 0, "0");
    header[124] = 0x80;
    // Recompute the checksum.
    header.fill(0x20, 148, 156);
    const sum = header.reduce((n, b) => n + b, 0);
    header.set(new TextEncoder().encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148);
    const tar = new Uint8Array(1536);
    tar.set(header);
    const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball: await gzip(tar) });
    await rejects(validatePublishPayload(scoped, body), 400, /size encoding/);
  });

  it("a decompression bomb is 400 as soon as it passes the limit", async () => {
    const bomb = await buildBombTarball(130 * 1024 * 1024, 64 * 1024 * 1024);
    expect(bomb.byteLength).toBeLessThan(8 * 1024 * 1024);
    const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball: bomb });
    await rejects(validatePublishPayload(scoped, body), 400, /too large when unpacked/);
  }, 30_000);

  it("400 without waiting for the body when the size the header claims exceeds the limit", async () => {
    const tar = tarHeader("package/a", 0o7777777777, "0");
    const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball: await gzip(tar) });
    await rejects(validatePublishPayload(scoped, body), 400, /entry size/);
  });

  describe("paths", () => {
    const unsafe: [string, TarEntry][] = [
      ["starts with ../", { path: "../evil", content: "x" }],
      [".. in the middle", { path: "package/../../evil", content: "x" }],
      ["backslash ..", { path: "package\\..\\evil", content: "x" }],
      ["absolute path", { path: "/etc/passwd", content: "x" }],
      ["Windows drive", { path: "C:evil", content: "x" }],
      ["empty path", { path: "", content: "x" }],
      [".. hidden in a pax path", { path: "package/ok", content: "x", pax: { path: "package/../evil" } }],
      ["absolute pax path", { path: "package/ok", content: "x", pax: { path: "/evil" } }],
      [".. in a GNU long name", { path: "package/ok", content: "x", longName: "package/../evil" }],
      ["directory ..", { path: "../", type: "dir" }],
    ];
    it.each(unsafe)("%s is 400", async (_label, entry) => {
      const body = await bodyWithEntries([{ path: "package/package.json", content: "{}" }, entry]);
      await rejects(validatePublishPayload(scoped, body), 400, /unsafe entry path/);
    });

    it("also checks .. that arrives via the ustar prefix", async () => {
      const header = tarHeader("evil", 0, "0");
      header.set(new TextEncoder().encode("../x"), 345);
      header.fill(0x20, 148, 156);
      const sum = header.reduce((n, b) => n + b, 0);
      header.set(new TextEncoder().encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148);
      const tar = new Uint8Array(1536);
      tar.set(header);
      const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball: await gzip(tar) });
      await rejects(validatePublishPayload(scoped, body), 400, /unsafe entry path/);
    });

    it("accepts .. inside a name when it is not a segment", async () => {
      const body = await bodyWithEntries([{ path: "package/a..b/..c", content: "x" }]);
      await expect(validatePublishPayload(scoped, body)).resolves.toBeDefined();
    });
  });

  describe("entry types", () => {
    it.each([
      ["symbolic link", { path: "package/link", type: "symlink", linkname: "/etc/passwd" }],
      ["hard link", { path: "package/hard", type: "hardlink", linkname: "package/a" }],
    ] satisfies [string, TarEntry][])("%s is 400", async (_label, entry) => {
      const body = await bodyWithEntries([{ path: "package/package.json", content: "{}" }, entry]);
      await rejects(validatePublishPayload(scoped, body), 400, /unsupported entry type/);
    });

    it.each(["3", "4", "6", "K", "Z"])("typeflag %s is 400", async (flag) => {
      const tar = new Uint8Array(2048);
      tar.set(tarHeader("package/x", 0, flag));
      tar.set(tarHeader("package/a", 0, "0"), 512);
      const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball: await gzip(tar) });
      await rejects(validatePublishPayload(scoped, body), 400, /unsupported entry type/);
    });
  });

  it("400 when a pax metadata entry greatly exceeds the limit", async () => {
    const tar = new Uint8Array(512 * 3);
    tar.set(tarHeader("PaxHeader", 2 * 1024 * 1024, "x"));
    const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball: await gzip(tar) });
    await rejects(validatePublishPayload(scoped, body), 400, /metadata/);
  });

  it("400 when a pax record is corrupt", async () => {
    const data = new TextEncoder().encode("99 path=x\n");
    const tar = new Uint8Array(512 * 4);
    tar.set(tarHeader("PaxHeader", data.length, "x"));
    tar.set(data, 512);
    tar.set(tarHeader("package/a", 0, "0"), 1024);
    const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball: await gzip(tar) });
    await rejects(validatePublishPayload(scoped, body), 400, /pax/);
  });
});

describe("validatePublishPayload: dist-tags", () => {
  const withTags = (distTags: Record<string, string> | null) =>
    buildPublishBody({ name: "@acme/ui", version: "1.0.0", distTags });

  it("latest when absent or empty", async () => {
    expect((await validatePublishPayload(scoped, await withTags(null))).distTags).toEqual(["latest"]);
    expect((await validatePublishPayload(scoped, await withTags({}))).distTags).toEqual(["latest"]);
  });

  it("--tag next: returns the list of keys", async () => {
    expect((await validatePublishPayload(scoped, await withTags({ next: "1.0.0" }))).distTags).toEqual(["next"]);
    expect((await validatePublishPayload(scoped, await withTags({ latest: "1.0.0", beta: "1.0.0" }))).distTags).toEqual(
      ["latest", "beta"],
    );
  });

  it("a SemVer-shaped tag, an empty name, or a tag over 256 characters is 400", async () => {
    await rejects(validatePublishPayload(scoped, await withTags({ "1.0.0": "1.0.0" })), 400, /dist-tag/);
    await rejects(validatePublishPayload(scoped, await withTags({ "": "1.0.0" })), 400, /dist-tag/);
    await rejects(validatePublishPayload(scoped, await withTags({ ["a".repeat(257)]: "1.0.0" })), 400, /dist-tag/);
    await expect(validatePublishPayload(scoped, await withTags({ ["a".repeat(256)]: "1.0.0" }))).resolves.toBeDefined();
  });

  it("400 when the value differs from the version being published", async () => {
    await rejects(validatePublishPayload(scoped, await withTags({ latest: "2.0.0" })), 400, /must point/);
    await rejects(validatePublishPayload(scoped, { ...(await withTags(null)), "dist-tags": { latest: 1 } }), 400);
  });

  it("400 when it is not an object", async () => {
    await rejects(validatePublishPayload(scoped, { ...(await withTags(null)), "dist-tags": [] }), 400);
    await rejects(validatePublishPayload(scoped, { ...(await withTags(null)), "dist-tags": "latest" }), 400);
  });
});

describe("blobKeyForIntegrity", () => {
  it("turns a sha512 SRI into a 128-character lowercase hex key", async () => {
    const integrity = await sha512Integrity(new TextEncoder().encode("hello"));
    const key = blobKeyForIntegrity(integrity);
    expect(key).toMatch(/^blobs\/sha512\/[0-9a-f]{128}\.tgz$/);
    const hex = key.slice("blobs/sha512/".length, -".tgz".length);
    const bytes = Uint8Array.from(hex.match(/../g) ?? [], (h) => Number.parseInt(h, 16));
    expect(`sha512-${toBase64(bytes)}`).toBe(integrity);
  });

  it.each([
    ["prefix", `sha256-${"A".repeat(86)}==`],
    ["empty value", ""],
    ["length", `sha512-${"A".repeat(43)}=`],
    ["not base64", `sha512-${"!".repeat(86)}==`],
    ["non-canonical base64", `sha512-${"A".repeat(85)}B==`],
    ["multiple hashes", `sha512-${"A".repeat(86)}== sha512-${"A".repeat(86)}==`],
  ])("TypeError when the format is wrong: %s", (_label, integrity) => {
    expect(() => blobKeyForIntegrity(integrity)).toThrow(TypeError);
  });
});

describe("validatePublishPayload: inputs where an extractor and the checker can disagree", () => {
  const Z = (n: number) => new Uint8Array(n);
  const rawBody = async (tar: Uint8Array) =>
    buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball: await gzip(tar) });
  const okFile = () => fileBlocks("package/package.json", "{}");

  it("400 when an entry follows a single zero block", async () => {
    const tar = concatBytes(okFile(), Z(512), fileBlocks("../evil", "x"), Z(1024));
    await rejects(validatePublishPayload(scoped, await rawBody(tar)), 400, /after the end-of-archive/);
  });

  it("400 when non-zero data follows the end block", async () => {
    const trailing = Z(2048);
    trailing[1500] = 1;
    const tar = concatBytes(okFile(), Z(1024), trailing);
    await rejects(validatePublishPayload(scoped, await rawBody(tar)), 400, /after the end-of-archive/);
  });

  it("an archive that ends with zero padding after the end block (record padding) and a single zero block passes", async () => {
    const padded = concatBytes(okFile(), Z(10240 - 512 - 512));
    await expect(validatePublishPayload(scoped, await rawBody(padded))).resolves.toBeDefined();
    await expect(validatePublishPayload(scoped, await rawBody(concatBytes(okFile(), Z(512))))).resolves.toBeDefined();
  });

  it("400 when the pax path is safe but the ustar name is ../x", async () => {
    const tar = concatBytes(okFile(), paxEntry({ path: "package/safe" }), fileBlocks("../x", "x"), Z(1024));
    await rejects(validatePublishPayload(scoped, await rawBody(tar)), 400, /unsafe entry path/);
  });

  it("400 when the pax path is unsafe even if the ustar name is safe", async () => {
    const tar = concatBytes(okFile(), paxEntry({ path: "../x" }), fileBlocks("package/safe", "x"), Z(1024));
    await rejects(validatePublishPayload(scoped, await rawBody(tar)), 400, /unsafe entry path/);
  });

  it("400 when L and x are both present and only one is unsafe; passes when both are safe", async () => {
    const longName = (name: string) => {
      const data = new TextEncoder().encode(`${name}\0`);
      const padding = new Uint8Array(Math.ceil(data.length / 512) * 512);
      padding.set(data);
      return concatBytes(tarHeader("././@LongLink", data.length, "L"), padding);
    };
    for (const [l, x, status] of [
      ["package/safe", "../x", 400],
      ["../x", "package/safe", 400],
      ["package/l", "package/x", 200],
    ] as const) {
      const tar = concatBytes(okFile(), longName(l), paxEntry({ path: x }), fileBlocks("", "x"), Z(1024));
      const result = validatePublishPayload(scoped, await rawBody(tar));
      if (status === 200) {
        await expect(result).resolves.toBeDefined();
      } else {
        await rejects(result, status, /unsafe entry path/);
      }
    }
  });

  it("path, linkpath, and size on a global pax (g) are 400; a harmless record passes", async () => {
    const unsafeRecords: Record<string, string>[] = [{ path: "package/x" }, { size: "1" }, { linkpath: "x" }];
    for (const records of unsafeRecords) {
      const tar = concatBytes(paxEntry(records, "g"), okFile(), Z(1024));
      await rejects(validatePublishPayload(scoped, await rawBody(tar)), 400, /global pax/);
    }
    const harmless = concatBytes(paxEntry({ comment: "hi" }, "g"), okFile(), Z(1024));
    await expect(validatePublishPayload(scoped, await rawBody(harmless))).resolves.toBeDefined();
  });

  it("a pax size override is applied when skipping the body", async () => {
    // The header size is 0 but pax says 600 bytes. The entry after the body must still be checked normally.
    const body = new Uint8Array(1024);
    body.fill(0x41, 0, 600);
    const withOverride = concatBytes(paxEntry({ size: "600" }), tarHeader("package/a", 0, "0"), body, Z(1024));
    await expect(validatePublishPayload(scoped, await rawBody(withOverride))).resolves.toBeDefined();
    // Bytes inside the body that look like a header (../evil) are skipped by the override amount, so they are not read as an entry.
    const hidden = concatBytes(
      paxEntry({ size: "1024" }),
      tarHeader("package/a", 0, "0"),
      tarHeader("../evil", 0, "0"),
      Z(512),
      fileBlocks("package/b", "x"),
      Z(1024),
    );
    await expect(validatePublishPayload(scoped, await rawBody(hidden))).resolves.toBeDefined();
  });

  describe("octal fields", () => {
    const withField = (offset: number, text: string) => {
      const header = tarHeader("package/a", 0, "0");
      header.fill(0, offset, offset + 12);
      header.set(new TextEncoder().encode(text), offset);
      return fixChecksum(header);
    };
    const run = async (header: Uint8Array) => rawBody(concatBytes(header, Z(1024)));

    it.each(["7\0 7", "1 2", "12\0 3", "8", "-1", "\0\0\0\0"])("size %j is 400", async (text) => {
      await rejects(validatePublishPayload(scoped, await run(withField(124, text))), 400, /entry size/);
    });

    it.each(["00000000000\0", "00000000000 ", "000000000000", "     0\0", "0\0"])("size %j passes", async (text) => {
      await expect(validatePublishPayload(scoped, await run(withField(124, text)))).resolves.toBeDefined();
    });

    it("400 when the checksum field is malformed; space- and NUL-terminated forms pass", async () => {
      const header = tarHeader("package/a", 0, "0");
      const bad = header.slice();
      bad.set(new TextEncoder().encode("0\x000\x0001"), 148);
      await rejects(validatePublishPayload(scoped, await run(bad)), 400, /header/);
      const sum = header.reduce((n, b, i) => n + (i >= 148 && i < 156 ? 0x20 : b), 0);
      for (const text of [
        `${sum.toString(8).padStart(7, "0")}\0 `,
        `${sum.toString(8).padStart(6, "0")}\0 `,
        ` ${sum.toString(8)}\0`,
      ]) {
        const ok = header.slice();
        ok.fill(0, 148, 156);
        ok.set(new TextEncoder().encode(text.slice(0, 8)), 148);
        await expect(validatePublishPayload(scoped, await run(ok))).resolves.toBeDefined();
      }
    });
  });

  it.each(["a/b", "my tag", "a?b", "100%"])("dist-tag %j is 400", async (tag) => {
    const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", distTags: { [tag]: "1.0.0" } });
    await rejects(validatePublishPayload(scoped, body), 400, /dist-tag/);
  });
});

describe("validatePublishPayload: cumulative metadata-entry limit", () => {
  const Z = (n: number) => new Uint8Array(n);
  const rawBody = async (tar: Uint8Array) =>
    buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball: await gzip(tar) });
  const okFile = () => fileBlocks("package/package.json", "{}");
  const pathOf = (bytes: number) => `package/${"a".repeat(bytes - "package/".length)}`;

  it("400 even when a file follows 120 GNU long names of 1 MiB (memory-accumulation regression)", async () => {
    const parts: Uint8Array[] = [];
    const big = new Uint8Array(1024 * 1024);
    big.fill(0x61, 0, big.length - 1);
    for (let i = 0; i < 120; i++) {
      parts.push(tarHeader("././@LongLink", big.length, "L"), big);
    }
    parts.push(okFile(), Z(1024));
    await rejects(validatePublishPayload(scoped, await rawBody(concatBytes(...parts))), 400, /oversized tar metadata/);
  });

  it("400 even when a small L is repeated (one per kind)", async () => {
    const tar = concatBytes(longNameBlocks("package/a"), longNameBlocks("package/b"), okFile(), Z(1024));
    await rejects(validatePublishPayload(scoped, await rawBody(tar)), 400, /duplicate/);
  });

  it("two x entries in a row is 400", async () => {
    const tar = concatBytes(paxEntry({ comment: "a" }), paxEntry({ comment: "b" }), okFile(), Z(1024));
    await rejects(validatePublishPayload(scoped, await rawBody(tar)), 400, /duplicate/);
  });

  it("one x and one L pass, and repeating that per entry also passes", async () => {
    const one = () => concatBytes(longNameBlocks(pathOf(300)), paxEntry({ path: pathOf(300) }), fileBlocks("", "x"));
    await expect(
      validatePublishPayload(scoped, await rawBody(concatBytes(one(), one(), one(), Z(1024)))),
    ).resolves.toBeDefined();
  });

  it("400 when one pax has two path records", async () => {
    const tar = concatBytes(paxEntry({ path: "package/a" }), okFile(), Z(1024));
    const raw = await validatePublishPayload(scoped, await rawBody(tar));
    expect(raw).toBeDefined();
    const twice = new TextEncoder().encode("18 path=package/a\n18 path=package/b\n");
    const block = new Uint8Array(512);
    block.set(twice);
    const dup = concatBytes(tarHeader("PaxHeader", twice.length, "x"), block, okFile(), Z(1024));
    await rejects(validatePublishPayload(scoped, await rawBody(dup)), 400, /malformed pax header/);
  });

  it("400 when one pax has two size records", async () => {
    const twice = new TextEncoder().encode("11 size=10\n11 size=20\n");
    const block = new Uint8Array(512);
    block.set(twice);
    const dup = concatBytes(tarHeader("PaxHeader", twice.length, "x"), block, okFile(), Z(1024));
    await rejects(validatePublishPayload(scoped, await rawBody(dup)), 400, /malformed pax header/);
  });

  it("a path of 4096 bytes or less passes; over that, L, pax path, and ustar are all 400", async () => {
    await expect(
      validatePublishPayload(
        scoped,
        await rawBody(concatBytes(longNameBlocks(pathOf(4096)), fileBlocks("", "x"), Z(1024))),
      ),
    ).resolves.toBeDefined();
    await expect(
      validatePublishPayload(
        scoped,
        await rawBody(concatBytes(paxEntry({ path: pathOf(4096) }), fileBlocks("", "x"), Z(1024))),
      ),
    ).resolves.toBeDefined();
    await rejects(
      validatePublishPayload(
        scoped,
        await rawBody(concatBytes(longNameBlocks(pathOf(4097)), fileBlocks("", "x"), Z(1024))),
      ),
      400,
      /oversized tar metadata/,
    );
    await rejects(
      validatePublishPayload(
        scoped,
        await rawBody(concatBytes(paxEntry({ path: pathOf(4097) }), fileBlocks("", "x"), Z(1024))),
      ),
      400,
      /unsafe entry path/,
    );
  });

  it.each(["x", "L"])("an archive ending in a metadata entry (%s) is 400", async (kind) => {
    const meta = kind === "x" ? paxEntry({ comment: "c" }) : longNameBlocks("package/b");
    await rejects(
      validatePublishPayload(scoped, await rawBody(concatBytes(okFile(), meta, Z(1024)))),
      400,
      /ends with a metadata entry/,
    );
  });

  it("400 (too long) when a pax path is over 4096 bytes", async () => {
    // "data" repeated past the limit: 8 + 4 * 1050 = 4208 bytes.
    const tar = concatBytes(paxEntry({ path: `package/${"data".repeat(1050)}` }), fileBlocks("", "x"), Z(1024));
    await rejects(validatePublishPayload(scoped, await rawBody(tar)), 400, /unsafe entry path \(too long\)/);
  });

  it("metadata entries count toward the entry limit (20,000)", async () => {
    const header = tarHeader("PaxHeader", 0, "g");
    const tar = new Uint8Array(512 * 20_001 + 512 * 3);
    for (let i = 0; i < 20_001; i++) {
      tar.set(header, i * 512);
    }
    tar.set(okFile(), 512 * 20_001);
    await rejects(validatePublishPayload(scoped, await rawBody(tar)), 400, /too many entries/);
    // The same shape passes when it is under the limit.
    const fewer = new Uint8Array(512 * 100 + 1536);
    for (let i = 0; i < 100; i++) {
      fewer.set(header, i * 512);
    }
    fewer.set(okFile(), 512 * 100);
    await expect(validatePublishPayload(scoped, await rawBody(fewer))).resolves.toBeDefined();
  });

  it.each(["__proto__", "constructor", "prototype"])("dist-tag %s is 400", async (tag) => {
    const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0" });
    // Must be built with JSON.parse so __proto__ is an own key rather than a prototype assignment.
    body["dist-tags"] = JSON.parse(`{ ${JSON.stringify(tag)}: "1.0.0" }`);
    expect(Object.keys(body["dist-tags"] as object)).toEqual([tag]);
    await rejects(validatePublishPayload(scoped, body), 400, /dist-tag/);
  });
});

describe("validatePublishPayload: metadata body size limit and pax byte parsing", () => {
  const Z = (n: number) => new Uint8Array(n);
  const rawBody = async (tar: Uint8Array) =>
    buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball: await gzip(tar) });
  const okFile = () => fileBlocks("package/package.json", "{}");
  const validate = async (tar: Uint8Array) => validatePublishPayload(scoped, await rawBody(tar));
  /** Builds a pax header from the record text as given (the length field is written by hand too). */
  const rawPax = (text: string, typeflag = "x") => {
    const data = new TextEncoder().encode(text);
    const block = new Uint8Array(Math.ceil(data.length / 512) * 512);
    block.set(data);
    return concatBytes(tarHeader("PaxHeader", data.length, typeflag), block);
  };
  /** Pax record text whose length field is correct */
  const rec = (body: string) => {
    const base = body.length + 2;
    const length =
      base + String(base).length === base + String(base + 1).length - 1
        ? base + String(base).length
        : base + String(base + 1).length;
    return `${length} ${body}\n`;
  };
  const repeat = (unit: Uint8Array, times: number) => concatBytes(...Array.from({ length: times }, () => unit));

  it("400 when a 1 MiB pax body filled with small records plus a file is repeated 115 times", async () => {
    const unit = concatBytes(paxFillerEntry(1024 * 1024), fileBlocks("package/a", "x"));
    await rejects(validate(concatBytes(repeat(unit, 115), Z(1024))), 400, /oversized tar metadata/);
  });

  it("400 when the cumulative total exceeds 4 MiB even if each entry is within 16 KiB; just under passes", async () => {
    const unit = concatBytes(paxFillerEntry(16 * 1024), fileBlocks("package/a", "x"));
    await expect(validate(concatBytes(repeat(unit, 255), Z(1024)))).resolves.toBeDefined();
    await rejects(validate(concatBytes(repeat(unit, 257), Z(1024))), 400, /too much tar metadata/);
  });

  it("a pax or global pax body of exactly 16 KiB passes; one byte over is 400", async () => {
    for (const flag of ["x", "g"] as const) {
      await expect(validate(concatBytes(paxFillerEntry(16 * 1024, flag), okFile(), Z(1024)))).resolves.toBeDefined();
      await rejects(
        validate(concatBytes(paxFillerEntry(16 * 1024 + 1, flag), okFile(), Z(1024))),
        400,
        /oversized tar metadata/,
      );
    }
  });

  it("checks the decoded pax path, accepting a normal path and rejecting one with ..", async () => {
    await expect(
      validate(concatBytes(paxEntry({ path: "package/docs/file.js" }), fileBlocks("", "x"), Z(1024))),
    ).resolves.toBeDefined();
    await rejects(
      validate(concatBytes(paxEntry({ path: "package/docs/../x" }), fileBlocks("", "x"), Z(1024))),
      400,
      /unsafe entry path/,
    );
  });

  it("reads a path when another record follows it, and when the value contains =", async () => {
    const tar = concatBytes(rawPax(rec("path=package/a") + rec("mtime=1.5=2=3")), fileBlocks("", "x"), Z(1024));
    await expect(validate(tar)).resolves.toBeDefined();
    const bad = concatBytes(rawPax(rec("path=../x") + rec("mtime=1.5=2=3")), fileBlocks("", "x"), Z(1024));
    await rejects(validate(bad), 400, /unsafe entry path/);
  });

  it.each([
    ["length shorter than the actual record", "5 path=package/a\n"],
    ["length longer than the actual record", "99 path=package/a\n"],
    ["length is not a number", "x8 path=package/a\n"],
    ["length has a leading 0", "018 path=package/a\n"],
    ["no length field", " path=package/a\n"],
    ["no =", "14 pathpackage\n"],
    ["no newline", "17 path=package/ab"],
  ])("a record format error (%s) is 400", async (_label, text) => {
    await rejects(validate(concatBytes(rawPax(text), okFile(), Z(1024))), 400, /malformed pax header/);
  });

  it("400 when the pax size value is not a number", async () => {
    await rejects(validate(concatBytes(paxEntry({ size: "12x" }), okFile(), Z(1024))), 400, /invalid pax size/);
  });
});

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

describe("validatePublishPayload: 정상", () => {
  it("scoped 패키지, npm 클라이언트 파일명", async () => {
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

  it("scoped 패키지, tarballFilename 형태 파일명", async () => {
    const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", attachmentName: "ui-1.0.0.tgz" });
    await expect(validatePublishPayload(scoped, body)).resolves.toMatchObject({ version: "1.0.0" });
  });

  it("unscoped 패키지, prerelease 버전", async () => {
    const body = await buildPublishBody({ name: "left-pad", version: "1.0.0-beta.1+build" });
    await expect(validatePublishPayload(plain, body)).resolves.toMatchObject({ version: "1.0.0-beta.1+build" });
  });

  it("dist-tags, dist, length가 없어도 계산값을 쓴다", async () => {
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

  it("manifest에서 dist를 통째로 빼고 나머지는 그대로 둔다", async () => {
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

  it("디렉터리 엔트리, pax path, GNU long name을 받는다", async () => {
    const longPath = `package/${"d/".repeat(60)}file.js`;
    const body = await bodyWithEntries([
      { path: "package/", type: "dir" },
      { path: "package/a.js", content: "a", pax: { path: "package/b.js", mtime: "1.5" } },
      { path: "package/short", content: "c", longName: longPath },
    ]);
    await expect(validatePublishPayload(scoped, body)).resolves.toBeDefined();
  });

  it("access 필드는 무시한다", async () => {
    const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", body: { access: "public" } });
    await expect(validatePublishPayload(scoped, body)).resolves.toBeDefined();
  });
});

describe("validatePublishPayload: 본문 검증", () => {
  const ok = () => buildPublishBody({ name: "@acme/ui", version: "1.0.0" });

  it.each([null, [], "text", 1])("본문이 object가 아니면 400: %j", async (body) => {
    await rejects(validatePublishPayload(scoped, body), 400);
  });

  it("본문 이름이 경로 이름과 다르면 400", async () => {
    await rejects(
      validatePublishPayload(scoped, await buildPublishBody({ name: "@acme/other", version: "1.0.0" })),
      400,
    );
    await rejects(validatePublishPayload(scoped, { ...(await ok()), name: 1 }), 400);
  });

  it("버전이 2개면 400", async () => {
    const body = await ok();
    (body.versions as Record<string, unknown>)["1.0.1"] = { name: "@acme/ui", version: "1.0.1" };
    await rejects(validatePublishPayload(scoped, body), 400, /exactly one version/);
  });

  it("버전이 없으면 400", async () => {
    await rejects(validatePublishPayload(scoped, { ...(await ok()), versions: {} }), 400);
    await rejects(validatePublishPayload(scoped, { ...(await ok()), versions: [] }), 400);
  });

  it.each(["v1.0.0", "1.0", "latest", "01.0.0"])("잘못된 SemVer %s는 400", async (version) => {
    await rejects(validatePublishPayload(scoped, await buildPublishBody({ name: "@acme/ui", version })), 400, /semver/);
  });

  it("버전 manifest의 이름·버전이 어긋나면 400", async () => {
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

  it("attachment가 0개·2개면 400", async () => {
    await rejects(validatePublishPayload(scoped, { ...(await ok()), _attachments: {} }), 400, /exactly one attachment/);
    await rejects(validatePublishPayload(scoped, { ...(await ok()), _attachments: undefined }), 400);
    const body = await ok();
    const attachments = body._attachments as Record<string, unknown>;
    attachments["ui-1.0.0.tgz"] = attachments["@acme/ui-1.0.0.tgz"];
    await rejects(validatePublishPayload(scoped, body), 400, /exactly one attachment/);
  });

  it("attachment 파일명이 맞지 않으면 400", async () => {
    await rejects(
      validatePublishPayload(
        scoped,
        await buildPublishBody({ name: "@acme/ui", version: "1.0.0", attachmentName: "ui-1.0.1.tgz" }),
      ),
      400,
      /file name/,
    );
  });

  it("attachment data가 문자열이 아니면 400", async () => {
    await rejects(
      validatePublishPayload(
        scoped,
        await buildPublishBody({ name: "@acme/ui", version: "1.0.0", attachment: { data: 1 } }),
      ),
      400,
    );
  });

  it.each(["abc", "@@@@", "AAAA====", "AA=A"])("잘못된 base64 %j는 400", async (data) => {
    const body = await buildPublishBody({
      name: "@acme/ui",
      version: "1.0.0",
      attachment: { data, length: undefined },
    });
    await rejects(validatePublishPayload(scoped, body), 400, /base64/);
  });

  it("length가 디코드한 크기와 다르면 400", async () => {
    const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", attachment: { length: 1 } });
    await rejects(validatePublishPayload(scoped, body), 400, /length/);
  });

  it("빈 tarball은 400", async () => {
    const body = await buildPublishBody({
      name: "@acme/ui",
      version: "1.0.0",
      tarball: new Uint8Array(0),
    });
    await rejects(validatePublishPayload(scoped, body), 400, /empty/);
  });

  it("8 MiB를 넘으면 디코드 전에 413", async () => {
    // 디코드 전에 거부해야 하므로 base64로 올바르지 않은 문자가 섞여 있어도 413이 나와야 한다.
    const oversized = "@".repeat(Math.ceil(((8 * 1024 * 1024 + 1) * 4) / 3 / 4) * 4);
    const body = await buildPublishBody({
      name: "@acme/ui",
      version: "1.0.0",
      attachment: { data: oversized, length: undefined },
    });
    await rejects(validatePublishPayload(scoped, body), 413);
  });

  it("정확히 8 MiB는 크기 검사를 통과한다 (gzip 검사에서 400)", async () => {
    const body = await buildPublishBody({
      name: "@acme/ui",
      version: "1.0.0",
      tarball: new Uint8Array(8 * 1024 * 1024),
    });
    await rejects(validatePublishPayload(scoped, body), 400, /gzip/);
  });
});

describe("validatePublishPayload: 해시", () => {
  it("dist.integrity가 다르면 400", async () => {
    const other = await sha512Integrity(new Uint8Array([1]));
    const body = await buildPublishBody({
      name: "@acme/ui",
      version: "1.0.0",
      manifest: { dist: { integrity: other } },
    });
    await rejects(validatePublishPayload(scoped, body), 400, /integrity/);
  });

  it("dist.shasum이 다르면 400, 대문자 hex는 같은 값으로 본다", async () => {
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

  it("dist가 object가 아니면 400", async () => {
    const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", manifest: { dist: "x" } });
    await rejects(validatePublishPayload(scoped, body), 400, /dist/);
  });
});

describe("validatePublishPayload: gzip·tar", () => {
  it("gzip이 아니면 400", async () => {
    const body = await buildPublishBody({
      name: "@acme/ui",
      version: "1.0.0",
      tarball: tarBytes([{ path: "package/a", content: "a" }]),
    });
    await rejects(validatePublishPayload(scoped, body), 400, /gzip/);
  });

  it("gzip 매직만 맞고 깨진 데이터는 400", async () => {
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

  it("잘린 tar(본문이 모자람, 512 경계가 아님)는 400", async () => {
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

  it("파일 엔트리가 없으면 400", async () => {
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

  it("checksum이 틀린 헤더는 400", async () => {
    const tar = tarBytes([{ path: "package/a", content: "a" }]);
    tar[0] = (tar[0] as number) ^ 1;
    const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball: await gzip(tar) });
    await rejects(validatePublishPayload(scoped, body), 400, /header/);
  });

  it("해석할 수 없는 크기(base-256)는 400", async () => {
    const header = tarHeader("package/a", 0, "0");
    header[124] = 0x80;
    // checksum을 다시 맞춘다.
    header.fill(0x20, 148, 156);
    const sum = header.reduce((n, b) => n + b, 0);
    header.set(new TextEncoder().encode(`${sum.toString(8).padStart(6, "0")}\0 `), 148);
    const tar = new Uint8Array(1536);
    tar.set(header);
    const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball: await gzip(tar) });
    await rejects(validatePublishPayload(scoped, body), 400, /size encoding/);
  });

  it("압축폭탄은 상한을 넘는 즉시 400", async () => {
    const bomb = await buildBombTarball(130 * 1024 * 1024, 64 * 1024 * 1024);
    expect(bomb.byteLength).toBeLessThan(8 * 1024 * 1024);
    const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball: bomb });
    await rejects(validatePublishPayload(scoped, body), 400, /too large when unpacked/);
  }, 30_000);

  it("헤더가 말하는 크기가 상한을 넘으면 본문을 기다리지 않고 400", async () => {
    const tar = tarHeader("package/a", 0o7777777777, "0");
    const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball: await gzip(tar) });
    await rejects(validatePublishPayload(scoped, body), 400, /entry size/);
  });

  describe("경로", () => {
    const unsafe: [string, TarEntry][] = [
      ["../ 로 시작", { path: "../evil", content: "x" }],
      ["중간 ..", { path: "package/../../evil", content: "x" }],
      ["백슬래시 ..", { path: "package\\..\\evil", content: "x" }],
      ["절대 경로", { path: "/etc/passwd", content: "x" }],
      ["Windows 드라이브", { path: "C:evil", content: "x" }],
      ["빈 경로", { path: "", content: "x" }],
      ["pax path로 숨긴 ..", { path: "package/ok", content: "x", pax: { path: "package/../evil" } }],
      ["pax path 절대 경로", { path: "package/ok", content: "x", pax: { path: "/evil" } }],
      ["GNU long name의 ..", { path: "package/ok", content: "x", longName: "package/../evil" }],
      ["디렉터리 ..", { path: "../", type: "dir" }],
    ];
    it.each(unsafe)("%s는 400", async (_label, entry) => {
      const body = await bodyWithEntries([{ path: "package/package.json", content: "{}" }, entry]);
      await rejects(validatePublishPayload(scoped, body), 400, /unsafe entry path/);
    });

    it("ustar prefix로 들어온 .. 도 검사한다", async () => {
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

    it("이름에 ..이 들어 있어도 세그먼트가 아니면 받는다", async () => {
      const body = await bodyWithEntries([{ path: "package/a..b/..c", content: "x" }]);
      await expect(validatePublishPayload(scoped, body)).resolves.toBeDefined();
    });
  });

  describe("엔트리 종류", () => {
    it.each([
      ["심볼릭 링크", { path: "package/link", type: "symlink", linkname: "/etc/passwd" }],
      ["하드 링크", { path: "package/hard", type: "hardlink", linkname: "package/a" }],
    ] satisfies [string, TarEntry][])("%s는 400", async (_label, entry) => {
      const body = await bodyWithEntries([{ path: "package/package.json", content: "{}" }, entry]);
      await rejects(validatePublishPayload(scoped, body), 400, /unsupported entry type/);
    });

    it.each(["3", "4", "6", "K", "Z"])("typeflag %s는 400", async (flag) => {
      const tar = new Uint8Array(2048);
      tar.set(tarHeader("package/x", 0, flag));
      tar.set(tarHeader("package/a", 0, "0"), 512);
      const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball: await gzip(tar) });
      await rejects(validatePublishPayload(scoped, body), 400, /unsupported entry type/);
    });
  });

  it("pax 메타 엔트리가 상한을 크게 넘으면 400", async () => {
    const tar = new Uint8Array(512 * 3);
    tar.set(tarHeader("PaxHeader", 2 * 1024 * 1024, "x"));
    const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball: await gzip(tar) });
    await rejects(validatePublishPayload(scoped, body), 400, /metadata/);
  });

  it("pax 레코드가 깨졌으면 400", async () => {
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

  it("없거나 비어 있으면 latest", async () => {
    expect((await validatePublishPayload(scoped, await withTags(null))).distTags).toEqual(["latest"]);
    expect((await validatePublishPayload(scoped, await withTags({}))).distTags).toEqual(["latest"]);
  });

  it("--tag next: 키 목록을 돌려준다", async () => {
    expect((await validatePublishPayload(scoped, await withTags({ next: "1.0.0" }))).distTags).toEqual(["next"]);
    expect((await validatePublishPayload(scoped, await withTags({ latest: "1.0.0", beta: "1.0.0" }))).distTags).toEqual(
      ["latest", "beta"],
    );
  });

  it("SemVer 형태·빈 이름·256자 초과 태그는 400", async () => {
    await rejects(validatePublishPayload(scoped, await withTags({ "1.0.0": "1.0.0" })), 400, /dist-tag/);
    await rejects(validatePublishPayload(scoped, await withTags({ "": "1.0.0" })), 400, /dist-tag/);
    await rejects(validatePublishPayload(scoped, await withTags({ ["a".repeat(257)]: "1.0.0" })), 400, /dist-tag/);
    await expect(validatePublishPayload(scoped, await withTags({ ["a".repeat(256)]: "1.0.0" }))).resolves.toBeDefined();
  });

  it("값이 게시하는 버전과 다르면 400", async () => {
    await rejects(validatePublishPayload(scoped, await withTags({ latest: "2.0.0" })), 400, /must point/);
    await rejects(validatePublishPayload(scoped, { ...(await withTags(null)), "dist-tags": { latest: 1 } }), 400);
  });

  it("object가 아니면 400", async () => {
    await rejects(validatePublishPayload(scoped, { ...(await withTags(null)), "dist-tags": [] }), 400);
    await rejects(validatePublishPayload(scoped, { ...(await withTags(null)), "dist-tags": "latest" }), 400);
  });
});

describe("blobKeyForIntegrity", () => {
  it("sha512 SRI를 소문자 hex 128자 키로 바꾼다", async () => {
    const integrity = await sha512Integrity(new TextEncoder().encode("hello"));
    const key = blobKeyForIntegrity(integrity);
    expect(key).toMatch(/^blobs\/sha512\/[0-9a-f]{128}\.tgz$/);
    const hex = key.slice("blobs/sha512/".length, -".tgz".length);
    const bytes = Uint8Array.from(hex.match(/../g) ?? [], (h) => Number.parseInt(h, 16));
    expect(`sha512-${toBase64(bytes)}`).toBe(integrity);
  });

  it.each([
    ["접두사", `sha256-${"A".repeat(86)}==`],
    ["빈 값", ""],
    ["길이", `sha512-${"A".repeat(43)}=`],
    ["base64 아님", `sha512-${"!".repeat(86)}==`],
    ["비정규 base64", `sha512-${"A".repeat(85)}B==`],
    ["여러 해시", `sha512-${"A".repeat(86)}== sha512-${"A".repeat(86)}==`],
  ])("형식이 틀리면 TypeError: %s", (_label, integrity) => {
    expect(() => blobKeyForIntegrity(integrity)).toThrow(TypeError);
  });
});

describe("validatePublishPayload: 추출기와 해석이 갈릴 수 있는 입력", () => {
  const Z = (n: number) => new Uint8Array(n);
  const rawBody = async (tar: Uint8Array) =>
    buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball: await gzip(tar) });
  const okFile = () => fileBlocks("package/package.json", "{}");

  it("0 블록 하나 뒤에 엔트리가 이어지면 400", async () => {
    const tar = concatBytes(okFile(), Z(512), fileBlocks("../evil", "x"), Z(1024));
    await rejects(validatePublishPayload(scoped, await rawBody(tar)), 400, /after the end-of-archive/);
  });

  it("종료 블록 뒤에 0이 아닌 데이터가 있으면 400", async () => {
    const trailing = Z(2048);
    trailing[1500] = 1;
    const tar = concatBytes(okFile(), Z(1024), trailing);
    await rejects(validatePublishPayload(scoped, await rawBody(tar)), 400, /after the end-of-archive/);
  });

  it("종료 블록 뒤 0 패딩(레코드 패딩)과 0 블록 하나로 끝나는 아카이브는 통과", async () => {
    const padded = concatBytes(okFile(), Z(10240 - 512 - 512));
    await expect(validatePublishPayload(scoped, await rawBody(padded))).resolves.toBeDefined();
    await expect(validatePublishPayload(scoped, await rawBody(concatBytes(okFile(), Z(512))))).resolves.toBeDefined();
  });

  it("pax path는 안전하지만 ustar name이 ../x면 400", async () => {
    const tar = concatBytes(okFile(), paxEntry({ path: "package/safe" }), fileBlocks("../x", "x"), Z(1024));
    await rejects(validatePublishPayload(scoped, await rawBody(tar)), 400, /unsafe entry path/);
  });

  it("pax path가 위험하고 ustar name이 안전해도 400", async () => {
    const tar = concatBytes(okFile(), paxEntry({ path: "../x" }), fileBlocks("package/safe", "x"), Z(1024));
    await rejects(validatePublishPayload(scoped, await rawBody(tar)), 400, /unsafe entry path/);
  });

  it("L과 x가 함께 있고 하나만 위험하면 400, 둘 다 안전하면 통과", async () => {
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

  it("전역 pax(g)의 path·linkpath·size는 400, 무해한 레코드는 통과", async () => {
    const unsafeRecords: Record<string, string>[] = [{ path: "package/x" }, { size: "1" }, { linkpath: "x" }];
    for (const records of unsafeRecords) {
      const tar = concatBytes(paxEntry(records, "g"), okFile(), Z(1024));
      await rejects(validatePublishPayload(scoped, await rawBody(tar)), 400, /global pax/);
    }
    const harmless = concatBytes(paxEntry({ comment: "hi" }, "g"), okFile(), Z(1024));
    await expect(validatePublishPayload(scoped, await rawBody(harmless))).resolves.toBeDefined();
  });

  it("pax size override가 본문 건너뛰기에 반영된다", async () => {
    // 헤더의 size는 0이지만 pax가 600바이트라고 한다. 본문 뒤의 엔트리는 정상 검사되어야 한다.
    const body = new Uint8Array(1024);
    body.fill(0x41, 0, 600);
    const withOverride = concatBytes(paxEntry({ size: "600" }), tarHeader("package/a", 0, "0"), body, Z(1024));
    await expect(validatePublishPayload(scoped, await rawBody(withOverride))).resolves.toBeDefined();
    // 본문 안의 헤더처럼 보이는 바이트(../evil)는 override만큼 건너뛰므로 엔트리로 읽지 않는다.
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

  describe("8진수 필드", () => {
    const withField = (offset: number, text: string) => {
      const header = tarHeader("package/a", 0, "0");
      header.fill(0, offset, offset + 12);
      header.set(new TextEncoder().encode(text), offset);
      return fixChecksum(header);
    };
    const run = async (header: Uint8Array) => rawBody(concatBytes(header, Z(1024)));

    it.each(["7\0 7", "1 2", "12\0 3", "8", "-1", "\0\0\0\0"])("size %j는 400", async (text) => {
      await rejects(validatePublishPayload(scoped, await run(withField(124, text))), 400, /entry size/);
    });

    it.each(["00000000000\0", "00000000000 ", "000000000000", "     0\0", "0\0"])("size %j는 통과", async (text) => {
      await expect(validatePublishPayload(scoped, await run(withField(124, text)))).resolves.toBeDefined();
    });

    it("checksum 필드가 비정상이면 400, 공백·NUL 종결 형태는 통과", async () => {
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

  it.each(["a/b", "my tag", "a?b", "한글"])("dist-tag %j는 400", async (tag) => {
    const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0", distTags: { [tag]: "1.0.0" } });
    await rejects(validatePublishPayload(scoped, body), 400, /dist-tag/);
  });
});

describe("validatePublishPayload: 메타 엔트리 누적 상한", () => {
  const Z = (n: number) => new Uint8Array(n);
  const rawBody = async (tar: Uint8Array) =>
    buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball: await gzip(tar) });
  const okFile = () => fileBlocks("package/package.json", "{}");
  const pathOf = (bytes: number) => `package/${"a".repeat(bytes - "package/".length)}`;

  it("1 MiB GNU long name 120개 뒤에 파일이 와도 400 (메모리 누적 회귀)", async () => {
    const parts: Uint8Array[] = [];
    const big = new Uint8Array(1024 * 1024);
    big.fill(0x61, 0, big.length - 1);
    for (let i = 0; i < 120; i++) {
      parts.push(tarHeader("././@LongLink", big.length, "L"), big);
    }
    parts.push(okFile(), Z(1024));
    await rejects(validatePublishPayload(scoped, await rawBody(concatBytes(...parts))), 400, /oversized tar metadata/);
  });

  it("작은 L을 반복해도(종류당 1개) 400", async () => {
    const tar = concatBytes(longNameBlocks("package/a"), longNameBlocks("package/b"), okFile(), Z(1024));
    await rejects(validatePublishPayload(scoped, await rawBody(tar)), 400, /duplicate/);
  });

  it("x 2개 연속은 400", async () => {
    const tar = concatBytes(paxEntry({ comment: "a" }), paxEntry({ comment: "b" }), okFile(), Z(1024));
    await rejects(validatePublishPayload(scoped, await rawBody(tar)), 400, /duplicate/);
  });

  it("x 하나와 L 하나는 통과, 엔트리마다 반복해도 통과", async () => {
    const one = () => concatBytes(longNameBlocks(pathOf(300)), paxEntry({ path: pathOf(300) }), fileBlocks("", "x"));
    await expect(
      validatePublishPayload(scoped, await rawBody(concatBytes(one(), one(), one(), Z(1024)))),
    ).resolves.toBeDefined();
  });

  it("pax 하나에 path 레코드가 둘이면 400", async () => {
    const tar = concatBytes(paxEntry({ path: "package/a" }), okFile(), Z(1024));
    const raw = await validatePublishPayload(scoped, await rawBody(tar));
    expect(raw).toBeDefined();
    const twice = new TextEncoder().encode("18 path=package/a\n18 path=package/b\n");
    const block = new Uint8Array(512);
    block.set(twice);
    const dup = concatBytes(tarHeader("PaxHeader", twice.length, "x"), block, okFile(), Z(1024));
    await rejects(validatePublishPayload(scoped, await rawBody(dup)), 400, /malformed pax header/);
  });

  it("pax 하나에 size 레코드가 둘이면 400", async () => {
    const twice = new TextEncoder().encode("11 size=10\n11 size=20\n");
    const block = new Uint8Array(512);
    block.set(twice);
    const dup = concatBytes(tarHeader("PaxHeader", twice.length, "x"), block, okFile(), Z(1024));
    await rejects(validatePublishPayload(scoped, await rawBody(dup)), 400, /malformed pax header/);
  });

  it("4096바이트 이하 경로는 통과, 초과는 L·pax path·ustar 모두 400", async () => {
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

  it.each(["x", "L"])("메타 엔트리(%s)로 끝나는 아카이브는 400", async (kind) => {
    const meta = kind === "x" ? paxEntry({ comment: "c" }) : longNameBlocks("package/b");
    await rejects(
      validatePublishPayload(scoped, await rawBody(concatBytes(okFile(), meta, Z(1024)))),
      400,
      /ends with a metadata entry/,
    );
  });

  it("pax path가 글자 수로는 4096 이하여도 바이트가 넘으면 (too long)으로 400", async () => {
    // 한글은 글자당 3바이트라서 1400자 = 4200바이트. 글자 수 검사를 지나 후보 바이트 검사에서 걸린다.
    const tar = concatBytes(paxEntry({ path: `package/${"가".repeat(1400)}` }), fileBlocks("", "x"), Z(1024));
    await rejects(validatePublishPayload(scoped, await rawBody(tar)), 400, /unsafe entry path \(too long\)/);
  });

  it("메타 엔트리도 엔트리 수 상한(20,000)에 포함된다", async () => {
    const header = tarHeader("PaxHeader", 0, "g");
    const tar = new Uint8Array(512 * 20_001 + 512 * 3);
    for (let i = 0; i < 20_001; i++) {
      tar.set(header, i * 512);
    }
    tar.set(okFile(), 512 * 20_001);
    await rejects(validatePublishPayload(scoped, await rawBody(tar)), 400, /too many entries/);
    // 상한 이하이면 같은 형태가 통과한다.
    const fewer = new Uint8Array(512 * 100 + 1536);
    for (let i = 0; i < 100; i++) {
      fewer.set(header, i * 512);
    }
    fewer.set(okFile(), 512 * 100);
    await expect(validatePublishPayload(scoped, await rawBody(fewer))).resolves.toBeDefined();
  });

  it.each(["__proto__", "constructor", "prototype"])("dist-tag %s는 400", async (tag) => {
    const body = await buildPublishBody({ name: "@acme/ui", version: "1.0.0" });
    // JSON.parse로 만들어야 __proto__가 프로토타입 설정이 아니라 own key가 된다.
    body["dist-tags"] = JSON.parse(`{ ${JSON.stringify(tag)}: "1.0.0" }`);
    expect(Object.keys(body["dist-tags"] as object)).toEqual([tag]);
    await rejects(validatePublishPayload(scoped, body), 400, /dist-tag/);
  });
});

describe("validatePublishPayload: 메타 본문 크기 상한과 pax 바이트 파싱", () => {
  const Z = (n: number) => new Uint8Array(n);
  const rawBody = async (tar: Uint8Array) =>
    buildPublishBody({ name: "@acme/ui", version: "1.0.0", tarball: await gzip(tar) });
  const okFile = () => fileBlocks("package/package.json", "{}");
  const validate = async (tar: Uint8Array) => validatePublishPayload(scoped, await rawBody(tar));
  /** 레코드 텍스트 그대로 pax 헤더를 만든다(길이 필드도 직접 쓴다). */
  const rawPax = (text: string, typeflag = "x") => {
    const data = new TextEncoder().encode(text);
    const block = new Uint8Array(Math.ceil(data.length / 512) * 512);
    block.set(data);
    return concatBytes(tarHeader("PaxHeader", data.length, typeflag), block);
  };
  /** 길이 필드가 맞는 pax 레코드 텍스트 */
  const rec = (body: string) => {
    const base = body.length + 2;
    const length =
      base + String(base).length === base + String(base + 1).length - 1
        ? base + String(base).length
        : base + String(base + 1).length;
    return `${length} ${body}\n`;
  };
  const repeat = (unit: Uint8Array, times: number) => concatBytes(...Array.from({ length: times }, () => unit));

  it("작은 레코드로 채운 1 MiB pax 본문 + 파일을 115번 반복하면 400", async () => {
    const unit = concatBytes(paxFillerEntry(1024 * 1024), fileBlocks("package/a", "x"));
    await rejects(validate(concatBytes(repeat(unit, 115), Z(1024))), 400, /oversized tar metadata/);
  });

  it("엔트리별 상한(16 KiB) 이하여도 누적 4 MiB를 넘으면 400, 바로 아래는 통과", async () => {
    const unit = concatBytes(paxFillerEntry(16 * 1024), fileBlocks("package/a", "x"));
    await expect(validate(concatBytes(repeat(unit, 255), Z(1024)))).resolves.toBeDefined();
    await rejects(validate(concatBytes(repeat(unit, 257), Z(1024))), 400, /too much tar metadata/);
  });

  it("pax·전역 pax 본문은 정확히 16 KiB면 통과, 1바이트 넘으면 400", async () => {
    for (const flag of ["x", "g"] as const) {
      await expect(validate(concatBytes(paxFillerEntry(16 * 1024, flag), okFile(), Z(1024)))).resolves.toBeDefined();
      await rejects(
        validate(concatBytes(paxFillerEntry(16 * 1024 + 1, flag), okFile(), Z(1024))),
        400,
        /oversized tar metadata/,
      );
    }
  });

  it("멀티바이트 UTF-8 path를 바르게 디코드해 경로 검사에 쓴다", async () => {
    await expect(
      validate(concatBytes(paxEntry({ path: "package/한글/파일.js" }), fileBlocks("", "x"), Z(1024))),
    ).resolves.toBeDefined();
    await rejects(
      validate(concatBytes(paxEntry({ path: "package/한글/../x" }), fileBlocks("", "x"), Z(1024))),
      400,
      /unsafe entry path/,
    );
  });

  it("path 뒤에 다른 레코드가 와도, 값에 =가 있어도 읽는다", async () => {
    const tar = concatBytes(rawPax(rec("path=package/a") + rec("mtime=1.5=2=3")), fileBlocks("", "x"), Z(1024));
    await expect(validate(tar)).resolves.toBeDefined();
    const bad = concatBytes(rawPax(rec("path=../x") + rec("mtime=1.5=2=3")), fileBlocks("", "x"), Z(1024));
    await rejects(validate(bad), 400, /unsafe entry path/);
  });

  it.each([
    ["길이가 실제보다 짧다", "5 path=package/a\n"],
    ["길이가 실제보다 길다", "99 path=package/a\n"],
    ["길이가 숫자가 아니다", "x8 path=package/a\n"],
    ["길이에 선행 0", "018 path=package/a\n"],
    ["길이 필드가 없다", " path=package/a\n"],
    ["= 가 없다", "14 pathpackage\n"],
    ["개행이 없다", "17 path=package/ab"],
  ])("레코드 형식 오류(%s)는 400", async (_label, text) => {
    await rejects(validate(concatBytes(rawPax(text), okFile(), Z(1024))), 400, /malformed pax header/);
  });

  it("pax size 값이 숫자가 아니면 400", async () => {
    await rejects(validate(concatBytes(paxEntry({ size: "12x" }), okFile(), Z(1024))), 400, /invalid pax size/);
  });
});

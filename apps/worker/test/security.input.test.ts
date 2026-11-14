import { createMemoryPorts } from "@minpm/protocol-tests/memory";
import { blobKeyForIntegrity, MAX_JSON_DEPTH, MAX_PUBLISH_BODY_BYTES, MAX_TARBALL_BYTES } from "@minpm/registry-core";
import { describe, expect, it } from "vitest";
import { createTestApp, principal } from "./support/app-harness.ts";

/** 입력 공격 (§10.2, NFR-03). 소유: F4(publish). */

// ---- 테스트 픽스처 빌더 (웹 표준 API만 사용) ----

interface TarEntry {
  path: string;
  content?: string;
  type?: "file" | "symlink" | "hardlink";
  linkname?: string;
}

const encoder = new TextEncoder();

function writeString(block: Uint8Array, offset: number, value: string, max: number): void {
  block.set(encoder.encode(value).subarray(0, max), offset);
}

function tarHeader(path: string, size: number, typeflag: string, linkname = ""): Uint8Array {
  const block = new Uint8Array(512);
  writeString(block, 0, path, 100);
  writeString(block, 100, "0000644\0", 8);
  writeString(block, 108, "0000000\0", 8);
  writeString(block, 116, "0000000\0", 8);
  writeString(block, 124, `${size.toString(8).padStart(11, "0")}\0`, 12);
  writeString(block, 136, "00000000000\0", 12);
  block.fill(0x20, 148, 156);
  writeString(block, 156, typeflag, 1);
  writeString(block, 157, linkname, 100);
  writeString(block, 257, "ustar\0", 6);
  writeString(block, 263, "00", 2);
  let sum = 0;
  for (const b of block) {
    sum += b;
  }
  writeString(block, 148, `${sum.toString(8).padStart(6, "0")}\0 `, 8);
  return block;
}

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function tarBytes(entries: TarEntry[]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const entry of entries) {
    const content = encoder.encode(entry.content ?? "");
    const typeflag = { file: "0", symlink: "2", hardlink: "1" }[entry.type ?? "file"];
    const size = typeflag === "0" ? content.length : 0;
    parts.push(tarHeader(entry.path, size, typeflag, entry.linkname));
    if (size > 0) {
      const padded = new Uint8Array(Math.ceil(size / 512) * 512);
      padded.set(content);
      parts.push(padded);
    }
  }
  parts.push(new Uint8Array(1024));
  return join(parts);
}

async function collect(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    chunks.push(value);
  }
  return join(chunks);
}

async function gzip(data: Uint8Array): Promise<Uint8Array> {
  const source = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(data);
      controller.close();
    },
  });
  return collect(
    source.pipeThrough(new CompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>),
  );
}

async function buildTarball(entries?: TarEntry[]): Promise<Uint8Array> {
  return gzip(tarBytes(entries ?? [{ path: "package/package.json", content: '{"name":"x"}' }]));
}

/** 선언 크기 `declaredSize`인 파일 하나와 총 `unpackedBytes`의 0을 청크로 gzip한다. 풀린 전체를 메모리에 올리지 않는다. */
async function buildBombTarball(unpackedBytes: number, declaredSize: number): Promise<Uint8Array> {
  const chunkSize = 1024 * 1024;
  let sent = -512;
  const source = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent === -512) {
        controller.enqueue(tarHeader("package/big.bin", declaredSize, "0"));
        sent = 0;
        return;
      }
      if (sent >= unpackedBytes) {
        controller.close();
        return;
      }
      const n = Math.min(chunkSize, unpackedBytes - sent);
      controller.enqueue(new Uint8Array(n));
      sent += n;
    },
  });
  return collect(
    source.pipeThrough(new CompressionStream("gzip") as unknown as ReadableWritablePair<Uint8Array, Uint8Array>),
  );
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

async function digest(algorithm: "SHA-1" | "SHA-512", data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest(algorithm, data as BufferSource));
}

async function sha512Integrity(data: Uint8Array): Promise<string> {
  return `sha512-${toBase64(await digest("SHA-512", data))}`;
}

async function sha1Hex(data: Uint8Array): Promise<string> {
  return Array.from(await digest("SHA-1", data), (b) => b.toString(16).padStart(2, "0")).join("");
}

const NAME = "@acme/ui";
const VERSION = "1.0.0";

/** libnpmpublish가 보내는 형태의 PUT 본문. `manifest`로 versions[VERSION]에 필드를 더한다. */
async function buildPublishBody(
  tarball: Uint8Array,
  manifest: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const attachmentName = `${NAME}-${VERSION}.tgz`;
  return {
    _id: NAME,
    name: NAME,
    "dist-tags": { latest: VERSION },
    versions: {
      [VERSION]: {
        name: NAME,
        version: VERSION,
        description: "fixture",
        dist: {
          integrity: await sha512Integrity(tarball),
          shasum: await sha1Hex(tarball),
          tarball: `https://client.invalid/${NAME}/-/${attachmentName}`,
        },
        ...manifest,
      },
    },
    access: null,
    _attachments: {
      [attachmentName]: {
        content_type: "application/octet-stream",
        data: toBase64(tarball),
        length: tarball.length,
      },
    },
  };
}

/** 압축이 거의 되지 않는 바이트. getRandomValues는 호출당 64 KiB까지다. */
function randomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i += 65536) {
    crypto.getRandomValues(out.subarray(i, Math.min(i + 65536, length)));
  }
  return out;
}

function nested(depth: number): unknown {
  let value: unknown = "leaf";
  for (let i = 0; i < depth; i++) {
    value = { n: value };
  }
  return value;
}

// ---- 테스트 ----

function setup() {
  const { blobs, metadata } = createMemoryPorts();
  const app = createTestApp({ principal: principal("publish"), deps: { blobs, metadata } });
  const put = (body: BodyInit | null, headers?: HeadersInit) =>
    app.send("PUT", "/@acme%2fui", { body, headers: { "content-type": "application/json", ...headers } });
  const putJson = (body: unknown) => put(JSON.stringify(body));
  return { blobs, metadata, put, putJson };
}

async function expectNothingStored(
  ctx: Pick<ReturnType<typeof setup>, "blobs" | "metadata">,
  tarball: Uint8Array,
): Promise<void> {
  expect(await ctx.blobs.head(blobKeyForIntegrity(await sha512Integrity(tarball)))).toBeNull();
  expect(await ctx.metadata.resolveVersion(NAME, VERSION)).toBeNull();
}

describe("publish 정상 경로", () => {
  it("유효한 본문은 200 { ok: true }이고 AVAILABLE로 보인다", async () => {
    const ctx = setup();
    const tarball = await buildTarball();
    const res = await ctx.putJson(await buildPublishBody(tarball));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toEqual({ ok: true });

    const record = await ctx.metadata.resolveVersion(NAME, VERSION);
    expect(record?.blob.sizeBytes).toBe(tarball.byteLength);
    expect(await ctx.blobs.head(record?.blob.key ?? "")).not.toBeNull();
  });

  it("같은 요청을 다시 보내면 409", async () => {
    const ctx = setup();
    const body = await buildPublishBody(await buildTarball());
    expect((await ctx.putJson(body)).status).toBe(200);
    const again = await ctx.putJson(body);
    expect(again.status).toBe(409);
    expect(again.headers.get("cache-control")).toBe("private, no-store");
  });

  it("깨진 JSON은 400", async () => {
    const ctx = setup();
    const res = await ctx.put('{"name":');
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty("error");
  });

  it("UTF-8이 아닌 본문은 400", async () => {
    const ctx = setup();
    expect((await ctx.put(new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]))).status).toBe(400);
  });

  it("본문이 없으면 400", async () => {
    const ctx = setup();
    expect((await ctx.put(null)).status).toBe(400);
  });

  it("Content-Length가 음이 아닌 10진 정수가 아니면 400", async () => {
    const ctx = setup();
    const body = JSON.stringify(await buildPublishBody(await buildTarball()));
    for (const value of ["abc", "-1", "1e3", "0x10"]) {
      expect((await ctx.put(body, { "content-length": value })).status).toBe(400);
    }
  });
});

describe("input hardening", () => {
  it("과도한 JSON 중첩을 거부한다", async () => {
    const ctx = setup();
    const tarball = await buildTarball();
    // 최상위 객체가 깊이 1이다. versions[VERSION].extra 아래로 중첩해 전체 깊이를 맞춘다.
    // 기본 본문에서 extra까지의 깊이는 3(최상위, versions, 버전 객체)이다.
    const withDepth = async (total: number) =>
      ctx.putJson(await buildPublishBody(tarball, { extra: nested(total - 3) }));

    const over = await withDepth(MAX_JSON_DEPTH + 1);
    expect(over.status).toBe(400);
    expect(await over.json()).toEqual({ error: expect.stringContaining("nesting") });
    await expectNothingStored(ctx, tarball);

    // 배열 중첩도 센다.
    let arrays: unknown = 1;
    for (let i = 0; i < MAX_JSON_DEPTH; i++) {
      arrays = [arrays];
    }
    const arrayRes = await ctx.putJson({ ...(await buildPublishBody(tarball)), extra: arrays });
    expect(arrayRes.status).toBe(400);
    expect(await arrayRes.json()).toEqual({ error: expect.stringContaining("nesting") });
    await expectNothingStored(ctx, tarball);

    // 상한 이내로 중첩된 필드를 가진 정상 본문은 통과한다.
    expect((await withDepth(MAX_JSON_DEPTH)).status).toBe(200);
  });

  it("문자열 안의 괄호와 이스케이프는 중첩 깊이로 세지 않는다", async () => {
    const ctx = setup();
    const tarball = await buildTarball();
    const tricky = `${"[".repeat(MAX_JSON_DEPTH * 4)}\\"${"{".repeat(MAX_JSON_DEPTH * 4)}\\\\`;
    const res = await ctx.putJson(await buildPublishBody(tarball, { description: tricky, extra: "}]" }));
    expect(res.status).toBe(200);
    expect((await ctx.metadata.resolveVersion(NAME, VERSION))?.manifest).toMatchObject({ description: tricky });
  });

  it("압축폭탄을 거부한다", async () => {
    const ctx = setup();
    // 풀면 129 MiB(> 16 × MAX_TARBALL_BYTES). 압축 크기는 상한보다 훨씬 작다.
    const bomb = await buildBombTarball(129 * 1024 * 1024, 64 * 1024 * 1024);
    expect(bomb.byteLength).toBeLessThan(MAX_TARBALL_BYTES);
    const res = await ctx.putJson(await buildPublishBody(bomb));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: expect.stringContaining("too large when unpacked") });
    await expectNothingStored(ctx, bomb);
  }, 30_000);

  it.each([
    ["../ 경로", { path: "../evil", content: "x" }, "unsafe entry path"],
    ["package 밖으로 나가는 경로", { path: "package/../../evil", content: "x" }, "unsafe entry path"],
    ["절대 경로", { path: "/etc/passwd", content: "x" }, "unsafe entry path"],
    ["심볼릭 링크", { path: "package/link", type: "symlink", linkname: "/etc/passwd" }, "unsupported entry type"],
    [
      "하드 링크",
      { path: "package/hard", type: "hardlink", linkname: "package/package.json" },
      "unsupported entry type",
    ],
  ] satisfies [string, TarEntry, string][])("tar slip과 링크를 거부한다: %s", async (_label, entry, reason) => {
    const ctx = setup();
    const tarball = await buildTarball([{ path: "package/package.json", content: "{}" }, entry]);
    const res = await ctx.putJson(await buildPublishBody(tarball));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: expect.stringContaining(reason) });
    await expectNothingStored(ctx, tarball);
  });

  it("8 MiB를 넘는 tarball을 413으로 거부한다", async () => {
    const ctx = setup();
    const tarball = randomBytes(MAX_TARBALL_BYTES + 1);
    const body = JSON.stringify(await buildPublishBody(tarball));
    // 본문은 라우트 상한 이하라서 라우트를 통과하고 검증 단계에서 413이 난다.
    expect(body.length).toBeLessThanOrEqual(MAX_PUBLISH_BODY_BYTES);
    expect((await ctx.put(body)).status).toBe(413);
    await expectNothingStored(ctx, tarball);
  });

  it("Content-Length가 본문 상한을 넘으면 본문을 읽지 않고 413", async () => {
    const ctx = setup();
    let pulled = false;
    // highWaterMark 0: 소비자가 읽기 전에는 pull되지 않는다.
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled = true;
          controller.enqueue(new Uint8Array(1));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const res = await ctx.put(stream, { "content-length": String(MAX_PUBLISH_BODY_BYTES + 1) });
    expect(res.status).toBe(413);
    expect(pulled).toBe(false);
  });

  it("Content-Length 없이 스트림으로 보낸 본문이 상한을 넘으면 413", async () => {
    const ctx = setup();
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += chunk.byteLength;
        controller.enqueue(chunk);
        // 끝없이 보낸다. 라우트가 상한에서 끊어야 한다.
      },
      cancel() {
        cancelled = true;
      },
    });
    const res = await ctx.put(stream);
    expect(res.status).toBe(413);
    expect(cancelled).toBe(true);
    expect(sent).toBeLessThan(MAX_PUBLISH_BODY_BYTES * 2);
  });
});

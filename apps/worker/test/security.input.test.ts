import { createMemoryPorts } from "@minpm/protocol-tests/memory";
import { blobKeyForIntegrity, MAX_JSON_DEPTH, MAX_PUBLISH_BODY_BYTES, MAX_TARBALL_BYTES } from "@minpm/registry-core";
import { describe, expect, it } from "vitest";
import { createTestApp, principal } from "./support/app-harness.ts";

/** Input attacks (§10.2, NFR-03). Owner: F4 (publish). */

// ---- test fixture builders (web-standard APIs only) ----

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

/** Gzips one file of declared size `declaredSize` and `unpackedBytes` of zeros, in chunks. Does not load the whole unpacked body into memory. */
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

/** A PUT body in the shape libnpmpublish sends. `manifest` adds fields to versions[VERSION]. */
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

/** Bytes that barely compress. getRandomValues is limited to 64 KiB per call. */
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

// ---- tests ----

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

describe("publish happy path", () => {
  it("a valid body is 200 { ok: true } and shows up as AVAILABLE", async () => {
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

  it("sending the same request again is 409", async () => {
    const ctx = setup();
    const body = await buildPublishBody(await buildTarball());
    expect((await ctx.putJson(body)).status).toBe(200);
    const again = await ctx.putJson(body);
    expect(again.status).toBe(409);
    expect(again.headers.get("cache-control")).toBe("private, no-store");
  });

  it("broken JSON is 400", async () => {
    const ctx = setup();
    const res = await ctx.put('{"name":');
    expect(res.status).toBe(400);
    expect(await res.json()).toHaveProperty("error");
  });

  it("a body that is not UTF-8 is 400", async () => {
    const ctx = setup();
    expect((await ctx.put(new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]))).status).toBe(400);
  });

  it("a missing body is 400", async () => {
    const ctx = setup();
    expect((await ctx.put(null)).status).toBe(400);
  });

  it("a Content-Length that is not a non-negative decimal integer is 400", async () => {
    const ctx = setup();
    const body = JSON.stringify(await buildPublishBody(await buildTarball()));
    for (const value of ["abc", "-1", "1e3", "0x10"]) {
      expect((await ctx.put(body, { "content-length": value })).status).toBe(400);
    }
  });
});

describe("input hardening", () => {
  it("rejects excessive JSON nesting", async () => {
    const ctx = setup();
    const tarball = await buildTarball();
    // The top-level object is depth 1. Nest under versions[VERSION].extra to hit the total depth.
    // In the default body, the depth down to extra is 3 (top level, versions, version object).
    const withDepth = async (total: number) =>
      ctx.putJson(await buildPublishBody(tarball, { extra: nested(total - 3) }));

    const over = await withDepth(MAX_JSON_DEPTH + 1);
    expect(over.status).toBe(400);
    expect(await over.json()).toEqual({ error: expect.stringContaining("nesting") });
    await expectNothingStored(ctx, tarball);

    // Array nesting counts too.
    let arrays: unknown = 1;
    for (let i = 0; i < MAX_JSON_DEPTH; i++) {
      arrays = [arrays];
    }
    const arrayRes = await ctx.putJson({ ...(await buildPublishBody(tarball)), extra: arrays });
    expect(arrayRes.status).toBe(400);
    expect(await arrayRes.json()).toEqual({ error: expect.stringContaining("nesting") });
    await expectNothingStored(ctx, tarball);

    // A valid body whose nested field stays within the limit passes.
    expect((await withDepth(MAX_JSON_DEPTH)).status).toBe(200);
  });

  it("brackets and escapes inside strings are not counted as nesting depth", async () => {
    const ctx = setup();
    const tarball = await buildTarball();
    const tricky = `${"[".repeat(MAX_JSON_DEPTH * 4)}\\"${"{".repeat(MAX_JSON_DEPTH * 4)}\\\\`;
    const res = await ctx.putJson(await buildPublishBody(tarball, { description: tricky, extra: "}]" }));
    expect(res.status).toBe(200);
    expect((await ctx.metadata.resolveVersion(NAME, VERSION))?.manifest).toMatchObject({ description: tricky });
  });

  it("rejects a compression bomb", async () => {
    const ctx = setup();
    // Unpacks to 129 MiB (> 16 × MAX_TARBALL_BYTES). The compressed size is far under the limit.
    const bomb = await buildBombTarball(129 * 1024 * 1024, 64 * 1024 * 1024);
    expect(bomb.byteLength).toBeLessThan(MAX_TARBALL_BYTES);
    const res = await ctx.putJson(await buildPublishBody(bomb));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: expect.stringContaining("too large when unpacked") });
    await expectNothingStored(ctx, bomb);
  }, 30_000);

  it.each([
    ["../ path", { path: "../evil", content: "x" }, "unsafe entry path"],
    ["a path that leaves package", { path: "package/../../evil", content: "x" }, "unsafe entry path"],
    ["an absolute path", { path: "/etc/passwd", content: "x" }, "unsafe entry path"],
    ["a symbolic link", { path: "package/link", type: "symlink", linkname: "/etc/passwd" }, "unsupported entry type"],
    [
      "a hard link",
      { path: "package/hard", type: "hardlink", linkname: "package/package.json" },
      "unsupported entry type",
    ],
  ] satisfies [string, TarEntry, string][])("rejects tar slip and links: %s", async (_label, entry, reason) => {
    const ctx = setup();
    const tarball = await buildTarball([{ path: "package/package.json", content: "{}" }, entry]);
    const res = await ctx.putJson(await buildPublishBody(tarball));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: expect.stringContaining(reason) });
    await expectNothingStored(ctx, tarball);
  });

  it("rejects a tarball over 8 MiB with 413", async () => {
    const ctx = setup();
    const tarball = randomBytes(MAX_TARBALL_BYTES + 1);
    const body = JSON.stringify(await buildPublishBody(tarball));
    // The body is under the route limit, so it passes the route and 413 happens at validation.
    expect(body.length).toBeLessThanOrEqual(MAX_PUBLISH_BODY_BYTES);
    expect((await ctx.put(body)).status).toBe(413);
    await expectNothingStored(ctx, tarball);
  });

  it("when Content-Length exceeds the body limit, returns 413 without reading the body", async () => {
    const ctx = setup();
    let pulled = false;
    // highWaterMark 0: not pulled until the consumer reads.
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

  it("a streamed body with no Content-Length is 413 once it exceeds the limit", async () => {
    const ctx = setup();
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += chunk.byteLength;
        controller.enqueue(chunk);
        // Sends forever. The route must cut it off at the limit.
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

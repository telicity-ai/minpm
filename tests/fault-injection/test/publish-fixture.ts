import type { ReadableWritablePair } from "node:stream/web";

/**
 * Builders for publish tests. Uses only web-standard APIs and imports no other files.
 * Must be copyable as-is into Workers (Miniflare) and Node tests.
 */

interface TarEntry {
  path: string;
  content?: string | Uint8Array;
  type?: "file" | "dir" | "symlink" | "hardlink";
  linkname?: string;
  /** Prepend a pax extended header (`x`) before this entry. Example: `{ path: "package/../evil" }` */
  pax?: Record<string, string>;
  /** Prepend a GNU long-name header (`L`) before this entry. */
  longName?: string;
}

const encoder = new TextEncoder();

function toBytes(content: string | Uint8Array | undefined): Uint8Array {
  return typeof content === "string" ? encoder.encode(content) : (content ?? new Uint8Array(0));
}

function writeString(block: Uint8Array, offset: number, value: string, max: number): void {
  block.set(encoder.encode(value).subarray(0, max), offset);
}

/** One ustar header block. Computes and writes the checksum. */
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

function padded(data: Uint8Array): Uint8Array {
  const out = new Uint8Array(Math.ceil(data.length / 512) * 512);
  out.set(data);
  return out;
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

function paxRecords(records: Record<string, string>): Uint8Array {
  const parts = Object.entries(records).map(([key, value]) => {
    const body = `${key}=${value}\n`;
    let length = encoder.encode(` ${body}`).length + 1;
    while (encoder.encode(`${length} ${body}`).length !== length) {
      length++;
    }
    return encoder.encode(`${length} ${body}`);
  });
  return join(parts);
}

/** Builds uncompressed ustar bytes from entries. Appends two zero blocks. */
function tarBytes(entries: TarEntry[]): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const entry of entries) {
    if (entry.pax) {
      const data = paxRecords(entry.pax);
      parts.push(tarHeader("PaxHeader", data.length, "x"), padded(data));
    }
    if (entry.longName !== undefined) {
      const data = encoder.encode(`${entry.longName}\0`);
      parts.push(tarHeader("././@LongLink", data.length, "L"), padded(data));
    }
    const content = toBytes(entry.content);
    const typeflag = { file: "0", dir: "5", symlink: "2", hardlink: "1" }[entry.type ?? "file"];
    const size = typeflag === "0" ? content.length : 0;
    parts.push(tarHeader(entry.path, size, typeflag, entry.linkname), padded(size > 0 ? content : new Uint8Array(0)));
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

/** Default tarball: a single `package/package.json`. */
export async function buildTarball(entries?: TarEntry[]): Promise<Uint8Array> {
  return gzip(tarBytes(entries ?? [{ path: "package/package.json", content: '{"name":"x"}' }]));
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

async function digest(algorithm: "SHA-1" | "SHA-512", data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest(algorithm, data));
}

export async function sha512Integrity(data: Uint8Array): Promise<string> {
  return `sha512-${toBase64(await digest("SHA-512", data))}`;
}

export async function sha1Hex(data: Uint8Array): Promise<string> {
  return Array.from(await digest("SHA-1", data), (b) => b.toString(16).padStart(2, "0")).join("");
}

interface PublishBodyOptions {
  name: string;
  version: string;
  /** Default: `buildTarball()` */
  tarball?: Uint8Array;
  /** Default: `{ latest: version }`. `null` omits the `dist-tags` field. */
  distTags?: Record<string, string> | null;
  /** Fields to overlay on `versions[version]`. Change `dist` here too. */
  manifest?: Record<string, unknown>;
  /** Attachment file name. Default: the npm client form `<name>-<version>.tgz` */
  attachmentName?: string;
  /** Fields to overlay on the attachment object (`data`, `length`, `content_type`) */
  attachment?: Record<string, unknown>;
  /** Fields to overlay on the top-level body. `undefined` omits that field. */
  body?: Record<string, unknown>;
}

/** Builds the PUT body libnpmpublish sends. integrity and shasum are computed from the tarball. */
export async function buildPublishBody(options: PublishBodyOptions): Promise<Record<string, unknown>> {
  const { name, version } = options;
  const tarball = options.tarball ?? (await buildTarball());
  const attachmentName = options.attachmentName ?? `${name}-${version}.tgz`;
  const body: Record<string, unknown> = {
    _id: name,
    name,
    "dist-tags": options.distTags === null ? undefined : (options.distTags ?? { latest: version }),
    versions: {
      [version]: {
        name,
        version,
        description: "fixture",
        dist: {
          integrity: await sha512Integrity(tarball),
          shasum: await sha1Hex(tarball),
          tarball: `https://client.invalid/${name}/-/${attachmentName}`,
        },
        ...options.manifest,
      },
    },
    access: null,
    _attachments: {
      [attachmentName]: {
        content_type: "application/octet-stream",
        data: toBase64(tarball),
        length: tarball.length,
        ...options.attachment,
      },
    },
    ...options.body,
  };
  for (const key of Object.keys(body)) {
    if (body[key] === undefined) {
      delete body[key];
    }
  }
  return body;
}

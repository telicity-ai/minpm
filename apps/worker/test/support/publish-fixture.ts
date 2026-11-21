/**
 * Publish-body builder for integration tests. Uses only web-standard APIs.
 * The same-named helpers in security.input.test.ts cannot be imported (importing a test file runs its tests),
 * so only what the integration tests need is kept here.
 */

const encoder = new TextEncoder();

function writeString(block: Uint8Array, offset: number, value: string, max: number): void {
  block.set(encoder.encode(value).subarray(0, max), offset);
}

function tarFileEntry(path: string, content: string): Uint8Array {
  const body = encoder.encode(content);
  const header = new Uint8Array(512);
  writeString(header, 0, path, 100);
  writeString(header, 100, "0000644\0", 8);
  writeString(header, 108, "0000000\0", 8);
  writeString(header, 116, "0000000\0", 8);
  writeString(header, 124, `${body.length.toString(8).padStart(11, "0")}\0`, 12);
  writeString(header, 136, "00000000000\0", 12);
  header.fill(0x20, 148, 156);
  writeString(header, 156, "0", 1);
  writeString(header, 257, "ustar\0", 6);
  writeString(header, 263, "00", 2);
  let sum = 0;
  for (const b of header) {
    sum += b;
  }
  writeString(header, 148, `${sum.toString(8).padStart(6, "0")}\0 `, 8);
  const padded = new Uint8Array(Math.ceil(body.length / 512) * 512);
  padded.set(body);
  const out = new Uint8Array(512 + padded.length + 1024);
  out.set(header);
  out.set(padded, 512);
  return out;
}

async function gzip(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A tgz containing only `package/package.json`. `marker` makes the bytes differ per version. */
export async function buildTarball(name: string, version: string, marker = ""): Promise<Uint8Array> {
  const manifest = JSON.stringify({ name, version, marker });
  return gzip(tarFileEntry("package/package.json", manifest));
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

/** `sha512-<base64>` computed independently of the server implementation. */
export async function sha512Integrity(data: Uint8Array): Promise<string> {
  return `sha512-${toBase64(await digest("SHA-512", data))}`;
}

/** SHA-1 hex computed independently of the server implementation. */
export async function sha1Hex(data: Uint8Array): Promise<string> {
  return Array.from(await digest("SHA-1", data), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A PUT body in the shape libnpmpublish sends. */
export async function buildPublishBody(
  name: string,
  version: string,
  tarball: Uint8Array,
  distTag = "latest",
): Promise<Record<string, unknown>> {
  const unscoped = name.slice(name.indexOf("/") + 1);
  const attachmentName = `${name}-${version}.tgz`;
  return {
    _id: name,
    name,
    "dist-tags": { [distTag]: version },
    versions: {
      [version]: {
        name,
        version,
        description: "integration fixture",
        dist: {
          integrity: await sha512Integrity(tarball),
          shasum: await sha1Hex(tarball),
          tarball: `https://client.invalid/${name}/-/${unscoped}-${version}.tgz`,
        },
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

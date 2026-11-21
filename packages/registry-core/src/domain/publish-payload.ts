import { badRequest, payloadTooLarge } from "./errors.ts";
import { MAX_TARBALL_BYTES } from "./limits.ts";
import type { PackageName } from "./package-name.ts";
import { tarballFilename } from "./tarball.ts";
import { isValidSemVer } from "./version.ts";

/** A publish request that passed validation (the result of §5.1 Validate). */
export interface ValidatedPublish {
  version: string;
  /** Manifest with `dist.tarball` and the client-sent dist fields removed. This is the stored value (§3.1). */
  manifest: Record<string, unknown>;
  /** Compressed tarball bytes */
  tarball: Uint8Array;
  /** SRI SHA-512 (`sha512-<base64>`) */
  integrity: string;
  /** hex SHA-1 */
  shasum: string;
  /** Usually `["latest"]`. Taken from the client's `dist-tags`. */
  distTags: string[];
}

/** Limit on the unpacked tar total. Cuts off a decompression bomb as soon as it is unpacked. */
const MAX_UNPACKED_TARBALL_BYTES = 16 * MAX_TARBALL_BYTES;
const MAX_TARBALL_ENTRIES = 20_000;
/** Body limit for a metadata entry such as pax or a GNU long name */
const MAX_META_ENTRY_BYTES = 16 * 1024;
/** Total body bytes metadata entries (`x`, `L`, `g`) may occupy across the whole tarball */
const MAX_META_TOTAL_BYTES = 4 * 1024 * 1024;
/** Maximum bytes of an entry path (ustar, pax `path`, GNU long name). Limits how much metadata entries accumulate in memory. */
const MAX_ENTRY_PATH_BYTES = 4096;
const MAX_DIST_TAG_LENGTH = 256;
const BLOCK = 512;

/**
 * Validates an `npm publish` PUT body (manifest + base64 `_attachments`) (§4.3, §5.1).
 * Checks that the path name, body name, and attachment filename agree, plus SemVer, exactly one attachment, base64, the size limit (`MAX_TARBALL_BYTES`),
 * that the client-sent integrity and shasum match, and the gzip and tar structure (decompression bomb, path escape).
 * Failure is thrown as RegistryError (400/413).
 */
export async function validatePublishPayload(pkg: PackageName, body: unknown): Promise<ValidatedPublish> {
  // 1. body name
  if (!isPlainObject(body)) {
    throw badRequest("publish body must be a JSON object");
  }
  if (typeof body.name !== "string" || body.name !== pkg.name) {
    throw badRequest("package name in body does not match the request path");
  }

  // 2. version
  const versions = body.versions;
  if (!isPlainObject(versions)) {
    throw badRequest("versions must be an object");
  }
  const versionKeys = Object.keys(versions);
  if (versionKeys.length !== 1) {
    throw badRequest("exactly one version must be published at a time");
  }
  const version = versionKeys[0] as string;
  if (!isValidSemVer(version)) {
    throw badRequest(`"${truncate(version)}" is not a valid semver version`);
  }
  const versionManifest = versions[version];
  if (!isPlainObject(versionManifest)) {
    throw badRequest("version manifest must be an object");
  }
  if (versionManifest.name !== pkg.name) {
    throw badRequest("package name in version manifest does not match the request path");
  }
  if (versionManifest.version !== version) {
    throw badRequest("version in manifest does not match its versions key");
  }

  // 3. attachment
  const attachments = body._attachments;
  if (!isPlainObject(attachments)) {
    throw badRequest("_attachments must be an object");
  }
  const attachmentKeys = Object.keys(attachments);
  if (attachmentKeys.length !== 1) {
    throw badRequest("exactly one attachment is required");
  }
  const attachmentName = attachmentKeys[0] as string;
  if (attachmentName !== `${pkg.name}-${version}.tgz` && attachmentName !== tarballFilename(pkg, version)) {
    throw badRequest("attachment file name does not match the package and version");
  }
  const attachment = attachments[attachmentName];
  if (!isPlainObject(attachment) || typeof attachment.data !== "string") {
    throw badRequest("attachment data must be a base64 string");
  }

  // 4. size (before decode) → decode
  const base64 = attachment.data;
  const expectedSize = decodedBase64Size(base64);
  if (expectedSize > MAX_TARBALL_BYTES) {
    throw payloadTooLarge(`tarball exceeds ${MAX_TARBALL_BYTES} bytes`);
  }
  const tarball = decodeBase64(base64);
  if (tarball.byteLength === 0) {
    throw badRequest("tarball is empty");
  }
  if (attachment.length !== undefined && attachment.length !== tarball.byteLength) {
    throw badRequest("attachment length does not match the decoded data");
  }

  // 5. hashes
  const integrity = `sha512-${toBase64(await digest("SHA-512", tarball))}`;
  const shasum = toHex(await digest("SHA-1", tarball));
  const dist = versionManifest.dist;
  if (dist !== undefined) {
    if (!isPlainObject(dist)) {
      throw badRequest("dist must be an object");
    }
    if (dist.integrity !== undefined && dist.integrity !== integrity) {
      throw badRequest("dist.integrity does not match the tarball");
    }
    if (dist.shasum !== undefined && (typeof dist.shasum !== "string" || dist.shasum.toLowerCase() !== shasum)) {
      throw badRequest("dist.shasum does not match the tarball");
    }
  }

  // 6. gzip and tar structure
  await inspectTarball(tarball);

  // 7. dist-tags
  const distTags = parseDistTags(body["dist-tags"], version);

  // 8. Manifest to store. dist is rebuilt on read (§3.1).
  const { dist: _dist, ...manifest } = versionManifest;
  return { version, manifest, tarball, integrity, shasum, distTags };
}

/** Storage key `blobs/sha512/<hex>.tgz`. Built from the SRI value. Adapters do not interpret this key. */
export function blobKeyForIntegrity(integrity: string): string {
  const match = /^sha512-([A-Za-z0-9+/]{86}==)$/.exec(integrity);
  if (!match) {
    throw new TypeError("integrity must be sha512-<base64 of 64 bytes>");
  }
  const encoded = match[1] as string;
  const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
  // A non-canonical encoding whose leftover bits in the last character are not 0 is rejected so it does not collapse onto the same key.
  if (bytes.byteLength !== 64 || toBase64(bytes) !== encoded) {
    throw new TypeError("integrity must be sha512-<base64 of 64 bytes>");
  }
  return `blobs/sha512/${toHex(bytes)}.tgz`;
}

function parseDistTags(raw: unknown, version: string): string[] {
  if (raw === undefined || raw === null) {
    return ["latest"];
  }
  if (!isPlainObject(raw)) {
    throw badRequest("dist-tags must be an object");
  }
  const tags = Object.keys(raw);
  if (tags.length === 0) {
    return ["latest"];
  }
  for (const tag of tags) {
    // A tag shaped like semver cannot be told apart from a version, so npm rejects it too.
    if (
      tag === "" ||
      tag.length > MAX_DIST_TAG_LENGTH ||
      isValidSemVer(tag) ||
      encodeURIComponent(tag) !== tag ||
      // Names that can drop the tag or pollute the prototype when the reader uses them as object keys
      tag === "__proto__" ||
      tag === "constructor" ||
      tag === "prototype"
    ) {
      throw badRequest(`"${truncate(tag)}" is not a valid dist-tag name`);
    }
    if (raw[tag] !== version) {
      throw badRequest(`dist-tag "${tag}" must point to the version being published`);
    }
  }
  return tags;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function truncate(value: string): string {
  return value.length > 64 ? `${value.slice(0, 64)}...` : value;
}

/** Decoded size from the base64 string length alone. 400 when the length is not a multiple of 4 or a character is outside the alphabet. */
function decodedBase64Size(base64: string): number {
  if (base64.length % 4 !== 0) {
    throw badRequest("attachment data is not valid base64");
  }
  let padding = 0;
  if (base64.endsWith("==")) {
    padding = 2;
  } else if (base64.endsWith("=")) {
    padding = 1;
  }
  return (base64.length / 4) * 3 - padding;
}

function decodeBase64(base64: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(base64)) {
    throw badRequest("attachment data is not valid base64");
  }
  let binary: string;
  try {
    binary = atob(base64);
  } catch {
    throw badRequest("attachment data is not valid base64");
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function digest(algorithm: "SHA-1" | "SHA-512", data: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest(algorithm, data));
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------------------------------------------------------------------------
// gzip and tar checks
// ---------------------------------------------------------------------------

/**
 * Streams the gzip inflate and checks the tar structure. Unpacked bytes are not buffered beyond what header parsing needs.
 * Stops immediately when the total or the entry count exceeds its limit.
 */
async function inspectTarball(tarball: Uint8Array<ArrayBuffer>): Promise<void> {
  if (tarball.byteLength < 2 || tarball[0] !== 0x1f || tarball[1] !== 0x8b) {
    throw badRequest("tarball is not gzip data");
  }
  const stream = new DecompressionStream("gzip");
  const writer = stream.writable.getWriter();
  // Do not await the write; it can deadlock against the read. Errors from bad input are caught on the read side.
  writer
    .write(tarball)
    .then(() => writer.close())
    .catch(() => undefined);
  const reader = stream.readable.getReader();
  const scanner = new TarScanner();
  let total = 0;
  try {
    for (;;) {
      let chunk: Awaited<ReturnType<typeof reader.read>>;
      try {
        chunk = await reader.read();
      } catch {
        throw badRequest("tarball is not valid gzip data");
      }
      if (chunk.done) {
        break;
      }
      total += chunk.value.byteLength;
      if (total > MAX_UNPACKED_TARBALL_BYTES) {
        throw badRequest("tarball is too large when unpacked");
      }
      scanner.push(chunk.value);
    }
    scanner.finish();
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

/** Tar header parser fed one chunk at a time. Skips file bodies and checks only path and type. */
class TarScanner {
  private readonly header = new Uint8Array(BLOCK);
  private headerFill = 0;
  private state: "header" | "body" | "padding" | "end" = "header";
  private remaining = 0;
  private padding = 0;
  /** Kind when this is a metadata entry (`x`, `L`) whose body must be collected */
  private collecting: "x" | "L" | "g" | null = null;
  /** Metadata-entry body buffer. Allocated once to the header size and filled in place. */
  private metaBuf = new Uint8Array(0);
  private metaFill = 0;
  private metaTotal = 0;
  /** Pax `path` and GNU long-name candidates for the next entry. Each one is checked as a safe path. */
  private pendingPaths: string[] = [];
  /** Metadata entries already seen before the next real entry. At most one of each kind, so pendingPaths is at most 2 (4096 bytes each). */
  private seenPax = false;
  private seenLongName = false;
  private paxPathSeen = false;
  private paxSizeSeen = false;
  private pendingSize: number | null = null;
  private entries = 0;
  private files = 0;

  push(chunk: Uint8Array): void {
    let pos = 0;
    while (pos < chunk.length) {
      if (this.state === "end") {
        // An extractor may keep parsing after the end block, so any non-zero byte is rejected.
        for (let i = pos; i < chunk.length; i++) {
          if (chunk[i] !== 0) {
            throw badRequest("tarball has data after the end-of-archive marker");
          }
        }
        return;
      }
      if (this.state === "header") {
        const take = Math.min(BLOCK - this.headerFill, chunk.length - pos);
        this.header.set(chunk.subarray(pos, pos + take), this.headerFill);
        this.headerFill += take;
        pos += take;
        if (this.headerFill === BLOCK) {
          this.headerFill = 0;
          this.onHeader();
        }
      } else if (this.state === "body") {
        const take = Math.min(this.remaining, chunk.length - pos);
        if (this.collecting) {
          this.metaBuf.set(chunk.subarray(pos, pos + take), this.metaFill);
          this.metaFill += take;
        }
        this.remaining -= take;
        pos += take;
        if (this.remaining === 0) {
          this.finishBody();
        }
      } else {
        const take = Math.min(this.padding, chunk.length - pos);
        this.padding -= take;
        pos += take;
        if (this.padding === 0) {
          this.state = "header";
        }
      }
    }
  }

  /** Called when the stream ends. */
  finish(): void {
    if (this.state !== "end" && !(this.state === "header" && this.headerFill === 0)) {
      throw badRequest("tarball is truncated");
    }
    if (this.seenPax || this.seenLongName) {
      throw badRequest("tarball ends with a metadata entry and no file");
    }
    if (this.files === 0) {
      throw badRequest("tarball contains no files");
    }
  }

  private onHeader(): void {
    const h = this.header;
    if (h.every((b) => b === 0)) {
      this.state = "end";
      return;
    }
    if (this.checksum() !== parseOctal(h.subarray(148, 156))) {
      throw badRequest("tarball has a corrupt tar header");
    }
    const type = h[156] === 0 ? "\0" : String.fromCharCode(h[156] as number);
    if ((h[124] as number) & 0x80) {
      throw badRequest("tarball uses an unsupported tar size encoding");
    }
    let size = parseOctal(h.subarray(124, 136));
    if (size === null || size > MAX_UNPACKED_TARBALL_BYTES) {
      throw badRequest("tarball has an invalid tar entry size");
    }

    if (type === "x" || type === "L" || type === "g") {
      if (size > MAX_META_ENTRY_BYTES || (type === "L" && size > MAX_ENTRY_PATH_BYTES + 1)) {
        throw badRequest("tarball has an oversized tar metadata entry");
      }
      this.metaTotal += size;
      if (this.metaTotal > MAX_META_TOTAL_BYTES) {
        throw badRequest("tarball has too much tar metadata");
      }
      if (++this.entries > MAX_TARBALL_ENTRIES) {
        throw badRequest("tarball has too many entries");
      }
      // Two of the same kind can disagree on which value wins, depending on the extractor.
      if (type === "x") {
        if (this.seenPax) {
          throw badRequest("tarball has duplicate tar metadata entries");
        }
        this.seenPax = true;
      } else if (type === "L") {
        if (this.seenLongName) {
          throw badRequest("tarball has duplicate tar metadata entries");
        }
        this.seenLongName = true;
      }
      this.collecting = type;
      this.metaBuf = new Uint8Array(size);
      this.metaFill = 0;
      this.enterBody(size);
      return;
    }
    if (type !== "0" && type !== "\0" && type !== "7" && type !== "5") {
      throw badRequest("tarball contains an unsupported entry type (links and devices are not allowed)");
    }

    // Extractors may pick different candidates, so every candidate that exists is checked.
    const candidates = [...this.pendingPaths];
    const headerPath = this.headerPath();
    if (headerPath !== "" || candidates.length === 0) {
      candidates.push(headerPath);
    }
    if (this.pendingSize !== null) {
      size = this.pendingSize;
    }
    this.pendingPaths = [];
    this.pendingSize = null;
    this.seenPax = false;
    this.seenLongName = false;
    this.paxPathSeen = false;
    this.paxSizeSeen = false;
    for (const path of candidates) {
      if (new TextEncoder().encode(path).length > MAX_ENTRY_PATH_BYTES) {
        throw badRequest("tarball contains an unsafe entry path (too long)");
      }
      assertSafePath(path);
    }
    if (++this.entries > MAX_TARBALL_ENTRIES) {
      throw badRequest("tarball has too many entries");
    }
    if (type !== "5") {
      this.files++;
    }
    this.enterBody(size);
  }

  private enterBody(size: number): void {
    this.remaining = size;
    this.padding = (BLOCK - (size % BLOCK)) % BLOCK;
    this.state = "body";
    if (size === 0) {
      this.finishBody();
    }
  }

  private finishBody(): void {
    if (this.collecting) {
      const data = this.metaBuf;
      if (this.collecting === "L") {
        const end = data.indexOf(0);
        this.pendingPaths.push(decode(end === -1 ? data : data.subarray(0, end)));
      } else {
        this.applyPax(data, this.collecting === "g");
      }
      this.collecting = null;
      this.metaBuf = new Uint8Array(0);
    }
    this.state = this.padding > 0 ? "padding" : "header";
  }

  /**
   * Reads the next entry's path and size from pax records (`<len> <key>=<value>\n`).
   * Length and key are read from the bytes; only the values that are used (`path`, `size`) are decoded. No string is built per record.
   */
  private applyPax(data: Uint8Array, global: boolean): void {
    let pos = 0;
    while (pos < data.length) {
      let digits = pos;
      let length = 0;
      while (digits < data.length && data[digits] !== 0x20) {
        const d = (data[digits] as number) - 0x30;
        // The body is at most 16 KiB, so a record length cannot be more than 6 digits.
        if (d < 0 || d > 9 || digits - pos >= 6) {
          throw badRequest("tarball has a malformed pax header");
        }
        length = length * 10 + d;
        digits++;
      }
      const end = pos + length;
      if (digits === pos || digits >= data.length || data[pos] === 0x30 || length === 0 || end > data.length) {
        throw badRequest("tarball has a malformed pax header");
      }
      if (data[end - 1] !== 0x0a) {
        throw badRequest("tarball has a malformed pax header");
      }
      const keyStart = digits + 1;
      const eq = data.subarray(keyStart, end - 1).indexOf(0x3d);
      if (eq === -1) {
        throw badRequest("tarball has a malformed pax header");
      }
      const key = bytesToAscii(data.subarray(keyStart, keyStart + eq));
      const value = data.subarray(keyStart + eq + 1, end - 1);
      if (global) {
        // A global header that rewrites every later entry's path or size can make the checker and the extractor disagree.
        if (key === "path" || key === "linkpath" || key === "size") {
          throw badRequest("tarball has an unsupported global pax header");
        }
      } else if (key === "path") {
        if (this.paxPathSeen) {
          throw badRequest("tarball has a malformed pax header");
        }
        if (value.length > MAX_ENTRY_PATH_BYTES) {
          throw badRequest("tarball contains an unsafe entry path (too long)");
        }
        this.paxPathSeen = true;
        this.pendingPaths.push(decode(value));
      } else if (key === "size") {
        if (this.paxSizeSeen) {
          throw badRequest("tarball has a malformed pax header");
        }
        this.paxSizeSeen = true;
        const text = value.length <= 16 ? decode(value) : "";
        if (!/^\d+$/.test(text) || Number(text) > MAX_UNPACKED_TARBALL_BYTES) {
          throw badRequest("tarball has an invalid pax size");
        }
        this.pendingSize = Number(text);
      }
      pos = end;
    }
  }

  private checksum(): number {
    let sum = 0;
    for (let i = 0; i < BLOCK; i++) {
      sum += i >= 148 && i < 156 ? 0x20 : (this.header[i] as number);
    }
    return sum;
  }

  private headerPath(): string {
    const h = this.header;
    const name = cString(h.subarray(0, 100));
    const isUstar = decode(h.subarray(257, 262)) === "ustar";
    const prefix = isUstar ? cString(h.subarray(345, 500)) : "";
    return prefix === "" ? name : `${prefix}/${name}`;
  }
}

function cString(bytes: Uint8Array): string {
  const end = bytes.indexOf(0);
  return decode(end === -1 ? bytes : bytes.subarray(0, end));
}

function decode(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

/** Octal field: optional leading spaces + octal digits + trailing NUL or spaces. Any other shape is null, because extractors disagree on the value. */
function parseOctal(field: Uint8Array): number | null {
  const match = /^ *([0-7]+)[\0 ]*$/.exec(decode(field));
  return match ? Number.parseInt(match[1] as string, 8) : null;
}

/** For key comparison. A long key (the keys we use are short) is left as an empty string instead of being decoded. */
function bytesToAscii(bytes: Uint8Array): string {
  return bytes.length <= 16 ? decode(bytes) : "";
}

/** Rejects an empty path, an absolute path, a `..` segment, NUL, and a Windows drive prefix. */
function assertSafePath(path: string): void {
  const unsafe =
    path === "" ||
    path.includes("\0") ||
    path.startsWith("/") ||
    path.startsWith("\\") ||
    /^[A-Za-z]:/.test(path) ||
    path.split(/[\\/]/).includes("..");
  if (unsafe) {
    throw badRequest("tarball contains an unsafe entry path");
  }
}

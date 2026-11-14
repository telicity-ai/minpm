import { badRequest, payloadTooLarge } from "./errors.ts";
import { MAX_TARBALL_BYTES } from "./limits.ts";
import type { PackageName } from "./package-name.ts";
import { tarballFilename } from "./tarball.ts";
import { isValidSemVer } from "./version.ts";

/** 검증을 통과한 게시 요청 (§5.1 Validate의 결과). */
export interface ValidatedPublish {
  version: string;
  /** `dist.tarball`과 클라이언트가 보낸 dist 필드를 뺀 manifest. 저장하는 값이다 (§3.1). */
  manifest: Record<string, unknown>;
  /** 압축된 tarball 원본 바이트 */
  tarball: Uint8Array;
  /** SRI SHA-512 (`sha512-<base64>`) */
  integrity: string;
  /** hex SHA-1 */
  shasum: string;
  /** 보통 `["latest"]`. 클라이언트의 `dist-tags`에서 가져온다. */
  distTags: string[];
}

/** 압축을 푼 tar 총량 상한. 압축폭탄을 풀리는 즉시 끊기 위한 값이다. */
const MAX_UNPACKED_TARBALL_BYTES = 16 * MAX_TARBALL_BYTES;
const MAX_TARBALL_ENTRIES = 20_000;
/** pax·GNU long name 같은 메타 엔트리 본문 상한 */
const MAX_META_ENTRY_BYTES = 16 * 1024;
/** tarball 전체에서 메타 엔트리(`x`·`L`·`g`) 본문이 차지할 수 있는 합계 */
const MAX_META_TOTAL_BYTES = 4 * 1024 * 1024;
/** 엔트리 경로(ustar·pax `path`·GNU long name)의 최대 바이트 수. 메타 엔트리가 메모리에 쌓이는 양을 제한한다. */
const MAX_ENTRY_PATH_BYTES = 4096;
const MAX_DIST_TAG_LENGTH = 256;
const BLOCK = 512;

/**
 * `npm publish` PUT 본문(manifest + base64 `_attachments`)을 검증한다 (§4.3, §5.1).
 * 경로의 이름·본문의 이름·attachment 파일명 일치, SemVer, attachment 1개, base64, 크기 상한(`MAX_TARBALL_BYTES`),
 * 클라이언트가 보낸 integrity/shasum 일치, gzip·tar 구조(압축폭탄, 경로 이탈)를 확인한다.
 * 실패는 RegistryError(400/413)로 던진다.
 */
export async function validatePublishPayload(pkg: PackageName, body: unknown): Promise<ValidatedPublish> {
  // 1. 본문 이름
  if (!isPlainObject(body)) {
    throw badRequest("publish body must be a JSON object");
  }
  if (typeof body.name !== "string" || body.name !== pkg.name) {
    throw badRequest("package name in body does not match the request path");
  }

  // 2. 버전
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

  // 4. 크기(디코드 전) → 디코드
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

  // 5. 해시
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

  // 6. gzip·tar 구조
  await inspectTarball(tarball);

  // 7. dist-tags
  const distTags = parseDistTags(body["dist-tags"], version);

  // 8. 저장할 manifest. dist는 조회 때 다시 만든다 (§3.1).
  const { dist: _dist, ...manifest } = versionManifest;
  return { version, manifest, tarball, integrity, shasum, distTags };
}

/** 저장소 키 `blobs/sha512/<hex>.tgz`. SRI 값에서 만든다. 어댑터는 이 키를 해석하지 않는다. */
export function blobKeyForIntegrity(integrity: string): string {
  const match = /^sha512-([A-Za-z0-9+/]{86}==)$/.exec(integrity);
  if (!match) {
    throw new TypeError("integrity must be sha512-<base64 of 64 bytes>");
  }
  const encoded = match[1] as string;
  const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0));
  // 마지막 문자의 남는 비트가 0이 아닌 비정규 표기는 같은 키로 합쳐지지 않게 거부한다.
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
    // semver 형태의 태그는 버전과 구분되지 않아 npm도 거부한다.
    if (
      tag === "" ||
      tag.length > MAX_DIST_TAG_LENGTH ||
      isValidSemVer(tag) ||
      encodeURIComponent(tag) !== tag ||
      // 읽는 쪽에서 객체 키로 쓰일 때 태그가 사라지거나 프로토타입이 오염될 수 있는 이름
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

/** base64 문자열 길이만으로 디코드 크기를 구한다. 4의 배수가 아니거나 허용 문자 밖이면 400. */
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
// gzip · tar 검사
// ---------------------------------------------------------------------------

/**
 * gzip을 스트리밍으로 풀며 tar 구조를 검사한다. 풀린 바이트는 버퍼링하지 않고 헤더 파싱에 필요한 만큼만 둔다.
 * 총량·엔트리 수 상한을 넘으면 즉시 중단한다.
 */
async function inspectTarball(tarball: Uint8Array<ArrayBuffer>): Promise<void> {
  if (tarball.byteLength < 2 || tarball[0] !== 0x1f || tarball[1] !== 0x8b) {
    throw badRequest("tarball is not gzip data");
  }
  const stream = new DecompressionStream("gzip");
  const writer = stream.writable.getWriter();
  // 쓰기를 기다리면 읽기와 맞물려 멈출 수 있어 기다리지 않는다. 잘못된 입력의 오류는 읽기 쪽에서 잡는다.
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

/** 청크 단위로 먹이는 tar 헤더 파서. 파일 본문은 건너뛰고 경로·종류만 검사한다. */
class TarScanner {
  private readonly header = new Uint8Array(BLOCK);
  private headerFill = 0;
  private state: "header" | "body" | "padding" | "end" = "header";
  private remaining = 0;
  private padding = 0;
  /** 본문을 모아야 하는 메타 엔트리(`x`, `L`)이면 그 종류 */
  private collecting: "x" | "L" | "g" | null = null;
  /** 메타 엔트리 본문 버퍼. 헤더의 size만큼 한 번만 할당하고 직접 채운다. */
  private metaBuf = new Uint8Array(0);
  private metaFill = 0;
  private metaTotal = 0;
  /** 다음 엔트리에 적용될 pax `path`·GNU long name 후보. 모두 안전 경로 검사를 거친다. */
  private pendingPaths: string[] = [];
  /** 다음 실제 엔트리 앞에 이미 나온 메타 엔트리. 종류마다 최대 1개만 허용하므로 pendingPaths는 최대 2개(각 4096바이트)다. */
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
        // 추출기가 종료 블록 뒤를 계속 파싱할 수 있으므로 0 외의 바이트는 받지 않는다.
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

  /** 스트림이 끝났을 때 호출한다. */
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
      // 같은 종류가 두 번 오면 어느 값이 이기는지 추출기마다 다를 수 있다.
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

    // 추출기마다 어느 후보를 쓸지 다를 수 있으니 존재하는 후보를 전부 검사한다.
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
   * pax 레코드(`<len> <key>=<value>\n`)에서 다음 엔트리의 path·size를 꺼낸다.
   * 길이·키는 바이트에서 읽고, 쓰는 값(`path`, `size`)만 디코드한다. 레코드마다 문자열을 만들지 않는다.
   */
  private applyPax(data: Uint8Array, global: boolean): void {
    let pos = 0;
    while (pos < data.length) {
      let digits = pos;
      let length = 0;
      while (digits < data.length && data[digits] !== 0x20) {
        const d = (data[digits] as number) - 0x30;
        // 본문이 16 KiB 이하라 레코드 길이는 6자리를 넘을 수 없다.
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
        // 전역 헤더가 이후 모든 엔트리의 경로·크기를 바꾸면 검사기와 추출기가 갈릴 수 있다.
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

/** 8진수 필드: 앞쪽 공백(선택) + 8진 숫자 + 뒤쪽 NUL·공백. 그 밖의 형태는 추출기마다 읽는 값이 달라 null. */
function parseOctal(field: Uint8Array): number | null {
  const match = /^ *([0-7]+)[\0 ]*$/.exec(decode(field));
  return match ? Number.parseInt(match[1] as string, 8) : null;
}

/** 키 비교용. 키가 길면(우리가 쓰는 키는 짧다) 디코드하지 않고 빈 문자열로 둔다. */
function bytesToAscii(bytes: Uint8Array): string {
  return bytes.length <= 16 ? decode(bytes) : "";
}

/** 빈 경로, 절대 경로, `..` 세그먼트, NUL, Windows 드라이브 접두를 거부한다. */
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

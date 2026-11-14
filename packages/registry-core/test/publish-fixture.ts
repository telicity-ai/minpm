/**
 * publish 테스트용 빌더. 웹 표준 API만 쓰고 다른 파일을 import하지 않는다.
 * Workers(Miniflare)와 Node 테스트에 그대로 복사해 쓸 수 있어야 한다.
 */

export interface TarEntry {
  path: string;
  content?: string | Uint8Array;
  type?: "file" | "dir" | "symlink" | "hardlink";
  linkname?: string;
  /** 이 엔트리 앞에 pax 확장 헤더(`x`)를 붙인다. 예: `{ path: "package/../evil" }` */
  pax?: Record<string, string>;
  /** 이 엔트리 앞에 GNU long name 헤더(`L`)를 붙인다. */
  longName?: string;
}

const encoder = new TextEncoder();

function toBytes(content: string | Uint8Array | undefined): Uint8Array {
  return typeof content === "string" ? encoder.encode(content) : (content ?? new Uint8Array(0));
}

function writeString(block: Uint8Array, offset: number, value: string, max: number): void {
  block.set(encoder.encode(value).subarray(0, max), offset);
}

/** ustar 헤더 한 블록. checksum을 계산해 넣는다. */
export function tarHeader(path: string, size: number, typeflag: string, linkname = ""): Uint8Array {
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

/** 헤더의 checksum 필드를 현재 내용에 맞게 다시 쓴다. 필드를 직접 고친 헤더를 만들 때 쓴다. */
export function fixChecksum(header: Uint8Array): Uint8Array {
  header.fill(0x20, 148, 156);
  let sum = 0;
  for (const b of header) {
    sum += b;
  }
  writeString(header, 148, `${sum.toString(8).padStart(6, "0")}\0 `, 8);
  return header;
}

/** pax 확장(`x`) 또는 전역(`g`) 헤더 블록과 레코드 본문. */
export function paxEntry(records: Record<string, string>, typeflag: "x" | "g" = "x"): Uint8Array {
  const data = paxRecords(records);
  return join([tarHeader("PaxHeader", data.length, typeflag), padded(data)]);
}

/**
 * 작은 레코드(`comment=xxx`)로 본문을 정확히 `bodyBytes` 바이트 채운 pax(`x`/`g`) 엔트리.
 * 메타 엔트리 크기 상한과 누적 상한을 시험할 때 쓴다. `bodyBytes`는 20 이상이어야 한다.
 */
export function paxFillerEntry(bodyBytes: number, typeflag: "x" | "g" = "x"): Uint8Array {
  const record = (length: number) => {
    const prefix = `${length} comment=`;
    return encoder.encode(`${prefix}${"x".repeat(length - prefix.length - 1)}\n`);
  };
  const parts: Uint8Array[] = [];
  let remaining = bodyBytes;
  while (remaining > 0) {
    // 마지막 레코드가 20바이트보다 작아지지 않게 남은 양에 따라 길이를 정한다.
    const length = remaining >= 140 ? 100 : remaining;
    parts.push(record(length));
    remaining -= length;
  }
  const data = join(parts);
  return join([tarHeader("PaxHeader", data.length, typeflag), padded(data)]);
}

/** GNU long name(`L`) 헤더 블록과 본문. 본문은 `name` + NUL이다. */
export function longNameBlocks(name: string): Uint8Array {
  const data = encoder.encode(`${name}\0`);
  return join([tarHeader("././@LongLink", data.length, "L"), padded(data)]);
}

/** 파일 엔트리(헤더 + 512 경계로 채운 본문)를 만든다. */
export function fileBlocks(path: string, content: string | Uint8Array = ""): Uint8Array {
  const data = toBytes(content);
  return join([tarHeader(path, data.length, "0"), padded(data)]);
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  return join(parts);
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

/** 엔트리 목록으로 ustar tar 바이트를 만든다(압축 안 함). 끝에 0 블록 두 개를 붙인다. */
export function tarBytes(entries: TarEntry[]): Uint8Array {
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

export async function gzip(data: Uint8Array): Promise<Uint8Array> {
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

/** 기본 tarball: `package/package.json` 하나. */
export async function buildTarball(entries?: TarEntry[]): Promise<Uint8Array> {
  return gzip(tarBytes(entries ?? [{ path: "package/package.json", content: '{"name":"x"}' }]));
}

/**
 * 압축폭탄 tarball: 파일 헤더 하나(선언 크기 `declaredSize`)와 총 `unpackedBytes`만큼의 0을 청크 스트림으로 gzip한다.
 * 풀린 전체를 메모리에 올리지 않는다.
 */
export async function buildBombTarball(unpackedBytes: number, declaredSize = unpackedBytes): Promise<Uint8Array> {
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

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

async function digest(algorithm: "SHA-1" | "SHA-512", data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest(algorithm, data as BufferSource));
}

export async function sha512Integrity(data: Uint8Array): Promise<string> {
  return `sha512-${toBase64(await digest("SHA-512", data))}`;
}

export async function sha1Hex(data: Uint8Array): Promise<string> {
  return Array.from(await digest("SHA-1", data), (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface PublishBodyOptions {
  name: string;
  version: string;
  /** 기본: `buildTarball()` */
  tarball?: Uint8Array;
  /** 기본: `{ latest: version }`. `null`이면 `dist-tags` 필드를 뺀다. */
  distTags?: Record<string, string> | null;
  /** `versions[version]`에 덮어쓸 필드. `dist`도 여기서 바꾼다. */
  manifest?: Record<string, unknown>;
  /** attachment 파일명. 기본: npm 클라이언트 형태 `<name>-<version>.tgz` */
  attachmentName?: string;
  /** attachment 객체에 덮어쓸 필드 (`data`, `length`, `content_type`) */
  attachment?: Record<string, unknown>;
  /** 본문 최상위에 덮어쓸 필드. `undefined`로 두면 그 필드를 뺀다. */
  body?: Record<string, unknown>;
}

/** libnpmpublish가 보내는 형태의 PUT 본문을 만든다. integrity·shasum은 tarball에서 계산한다. */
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

import {
  badRequest,
  MAX_JSON_DEPTH,
  MAX_PUBLISH_BODY_BYTES,
  type PackageName,
  payloadTooLarge,
  publish,
} from "@minpm/registry-core";
import type { RequestContext } from "../context.ts";
import { jsonResponse } from "../http.ts";

/**
 * `npm publish` PUT (§4.3, §5.1).
 *
 * 본문을 메모리에 올리기 전에 크기(`MAX_PUBLISH_BODY_BYTES`)와 JSON 중첩(`MAX_JSON_DEPTH`)을 검사한다 (§10.2).
 * tarball·manifest 검증과 저장은 registry-core의 `publish()`가 한다. 그 오류는 잡지 않고 그대로 올린다.
 */
export async function publishPackage(ctx: RequestContext, pkg: PackageName): Promise<Response> {
  const request = ctx.request;
  assertDeclaredLength(request.headers.get("content-length"));
  if (request.body === null) {
    throw badRequest("publish body is required");
  }
  const bytes = await readBounded(request.body, MAX_PUBLISH_BODY_BYTES);
  assertJsonDepth(bytes, MAX_JSON_DEPTH);

  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes));
  } catch {
    throw badRequest("publish body is not valid UTF-8 JSON");
  }

  await publish(ctx.deps, { pkg, body });
  return jsonResponse({ ok: true });
}

/** Content-Length가 있으면 형식과 상한을 본문을 읽기 전에 검사한다. 없거나 거짓이어도 `readBounded`가 막는다. */
function assertDeclaredLength(header: string | null): void {
  if (header === null) {
    return;
  }
  if (!/^\d+$/.test(header)) {
    throw badRequest("invalid content-length");
  }
  if (Number(header) > MAX_PUBLISH_BODY_BYTES) {
    throw payloadTooLarge(`publish body exceeds ${MAX_PUBLISH_BODY_BYTES} bytes`);
  }
}

/** 누적 길이가 상한을 넘는 즉시 스트림을 취소하고 413. 상한 없이 전부 읽는 API는 쓰지 않는다. */
async function readBounded(body: ReadableStream<Uint8Array>, limit: number): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => undefined);
      throw payloadTooLarge(`publish body exceeds ${limit} bytes`);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const OPEN = [0x7b, 0x5b]; // { [
const CLOSE = [0x7d, 0x5d]; // } ]

/**
 * 파싱 전에 `{`/`[` 중첩 깊이를 센다. 문자열 안의 괄호와 이스케이프는 세지 않는다.
 * UTF-8 멀티바이트는 ASCII 바이트와 겹치지 않으므로 바이트 스캔으로 충분하다.
 */
function assertJsonDepth(bytes: Uint8Array, max: number): void {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (const byte of bytes) {
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (byte === BACKSLASH) {
        escaped = true;
      } else if (byte === QUOTE) {
        inString = false;
      }
    } else if (byte === QUOTE) {
      inString = true;
    } else if (OPEN.includes(byte)) {
      depth++;
      if (depth > max) {
        throw badRequest(`publish body nesting exceeds ${max} levels`);
      }
    } else if (CLOSE.includes(byte)) {
      depth--;
    }
  }
}

import {
  type ByteRange,
  getTarball,
  type PackageName,
  RegistryError,
  type TarballResult,
  versionFromTarballFilename,
} from "@minpm/registry-core";
import type { RequestContext } from "../context.ts";
import { errorResponse } from "../http.ts";
import { ifNoneMatchHits } from "./packument.ts";

const PRIVATE_NO_STORE = "private, no-store";

/**
 * GET/HEAD tarball 스트리밍 (§4.1).
 *
 * 파일명에서 버전 부분만 꺼내 그대로 usecase에 넘긴다. 이 패키지의 파일명 형태가 아니면 404다.
 * 버전 형식 검사는 하지 않는다. AVAILABLE 버전만 조회되므로(없으면 404) 잘못된 버전도 같은 404다.
 * R2 목록으로 버전을 추론하지 않는다 (§3.1).
 */
export async function tarball(ctx: RequestContext, pkg: PackageName, filename: string): Promise<Response> {
  const version = versionFromTarballFilename(pkg, filename);
  if (version === null) {
    return errorResponse(404, "not found");
  }
  const isHead = ctx.request.method === "HEAD";
  // HEAD에는 Range를 적용하지 않는다.
  const range = isHead ? undefined : parseRange(ctx.request.headers);
  let result: TarballResult | null;
  try {
    result = await getTarball(ctx.deps, { pkg, version, ...(range ? { range } : {}) });
  } catch (error) {
    if (range !== undefined && error instanceof RegistryError && error.status === 416) {
      return unsatisfiableRange(ctx, pkg, version, error);
    }
    throw error;
  }
  if (result === null) {
    return errorResponse(404, "not found");
  }

  const etag = normalizeEtag(result.etag);
  const baseHeaders: Record<string, string> = { etag, "cache-control": PRIVATE_NO_STORE };

  // 조건부 요청(304)이 Range보다 우선한다. 만족 불가 Range도 unsatisfiableRange()가 같은 순서로 처리한다.
  if (ifNoneMatchHits(ctx.request.headers.get("if-none-match"), etag)) {
    await result.body.cancel();
    return new Response(null, { status: 304, headers: baseHeaders });
  }

  const headers = new Headers({
    ...baseHeaders,
    "content-type": "application/octet-stream",
    "accept-ranges": "bytes",
  });

  if (isHead) {
    // usecase 계약에 head 전용 경로가 없어 객체를 열었다 닫는다.
    await result.body.cancel();
    headers.set("content-length", String(result.sizeBytes));
    return new Response(null, { status: 200, headers });
  }
  return streamResponse(result, headers);
}

/**
 * usecase는 blob을 열기 전에 416을 던지므로 `RegistryError`에는 크기도 ETag도 없다.
 * RFC 9110의 416 `Content-Range`(`bytes` 뒤에 `*`와 전체 크기)와 If-None-Match 우선순위를 위해, 드문 이 오류 경로에서만
 * Range 없이 한 번 더 열어 크기와 ETag를 얻고 body는 바로 닫는다.
 */
async function unsatisfiableRange(
  ctx: RequestContext,
  pkg: PackageName,
  version: string,
  error: RegistryError,
): Promise<Response> {
  const full = await getTarball(ctx.deps, { pkg, version });
  if (full === null) {
    return errorResponse(404, "not found");
  }
  await full.body.cancel();
  const etag = normalizeEtag(full.etag);
  if (ifNoneMatchHits(ctx.request.headers.get("if-none-match"), etag)) {
    return new Response(null, { status: 304, headers: { etag, "cache-control": PRIVATE_NO_STORE } });
  }
  return errorResponse(416, error.message, {
    "content-range": `bytes */${full.sizeBytes}`,
    "accept-ranges": "bytes",
  });
}

function streamResponse(result: TarballResult, headers: Headers): Response {
  if (result.range) {
    const { offset, length } = result.range;
    headers.set("content-range", `bytes ${offset}-${offset + length - 1}/${result.sizeBytes}`);
    headers.set("content-length", String(length));
    return new Response(result.body, { status: 206, headers });
  }
  headers.set("content-length", String(result.sizeBytes));
  return new Response(result.body, { status: 200, headers });
}

/** 따옴표나 `W/"`로 시작하지 않는 etag는 강한 ETag 형식 `"…"`으로 감싼다. */
function normalizeEtag(etag: string): string {
  return etag.startsWith('"') || etag.startsWith('W/"') ? etag : `"${etag}"`;
}

/**
 * 단일 `bytes=a-b`, `bytes=a-`, `bytes=-n`만 받는다. 그 밖의 값(형식 오류, 다중 범위, 다른 단위, b < a)과
 * `If-Range`가 있는 요청은 Range를 무시하고 전체를 200으로 준다 (RFC 9110 §14.2).
 * 검증자를 미리 비교할 수 없어 If-Range는 항상 무시한다.
 */
function parseRange(headers: Headers): ByteRange | undefined {
  const value = headers.get("range");
  if (value === null || headers.has("if-range")) {
    return undefined;
  }
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (match === null) {
    return undefined;
  }
  const [, first = "", last = ""] = match;
  if (first === "" && last === "") {
    return undefined;
  }
  // 안전 정수를 넘는 값은 형식 오류로 보고 Range를 무시한다.
  const a = first === "" ? undefined : Number(first);
  const b = last === "" ? undefined : Number(last);
  if ((a !== undefined && !Number.isSafeInteger(a)) || (b !== undefined && !Number.isSafeInteger(b))) {
    return undefined;
  }
  if (a === undefined) {
    return { suffix: b as number };
  }
  if (b === undefined) {
    return { offset: a };
  }
  const offset = a;
  const end = b;
  return end < offset ? undefined : { offset, length: end - offset + 1 };
}

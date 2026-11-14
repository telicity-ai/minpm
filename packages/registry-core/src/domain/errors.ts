/**
 * HTTP 상태로 그대로 매핑되는 레지스트리 오류.
 * npm 클라이언트는 `{ "error": "<message>" }` 형태의 본문을 표시한다.
 */
export class RegistryError extends Error {
  override readonly name = "RegistryError";

  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function notImplemented(feature: string): RegistryError {
  return new RegistryError(501, `${feature} is not implemented yet`);
}

/** 400: 본문·형식 오류 (검증 실패) */
export const badRequest = (message: string): RegistryError => new RegistryError(400, message);
/** 401: 토큰이 없거나 맞지 않다. 이유를 구분해 알려 주지 않는다 (ADR-06 §2). */
export const unauthorized = (): RegistryError => new RegistryError(401, "unauthorized");
/** 403: 인증은 됐지만 권한·scope가 부족하다. */
export const forbidden = (message = "forbidden"): RegistryError => new RegistryError(403, message);
/** 404 */
export const notFound = (message = "not found"): RegistryError => new RegistryError(404, message);
/** 409: 같은 버전이 이미 있거나 게시 중이다 (INV-1). */
export const conflict = (message: string): RegistryError => new RegistryError(409, message);
/** 413: 본문이나 tarball이 상한을 넘는다 (§4.3). */
export const payloadTooLarge = (message: string): RegistryError => new RegistryError(413, message);

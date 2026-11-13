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

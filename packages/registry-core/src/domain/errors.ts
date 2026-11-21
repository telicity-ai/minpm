/**
 * Registry errors that map directly to HTTP statuses.
 * The npm client displays a body of the form `{ "error": "<message>" }`.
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

/** 400: body or format error (validation failed) */
export const badRequest = (message: string): RegistryError => new RegistryError(400, message);
/** 401: token is missing or does not match. The reason is not distinguished (ADR-06 §2). */
export const unauthorized = (): RegistryError => new RegistryError(401, "unauthorized");
/** 403: authenticated, but permission or scope is insufficient. */
export const forbidden = (message = "forbidden"): RegistryError => new RegistryError(403, message);
/** 404 */
export const notFound = (message = "not found"): RegistryError => new RegistryError(404, message);
/** 409: the same version already exists or a publish is in progress (INV-1). */
export const conflict = (message: string): RegistryError => new RegistryError(409, message);
/** 413: the body or tarball exceeds the limit (§4.3). */
export const payloadTooLarge = (message: string): RegistryError => new RegistryError(413, message);

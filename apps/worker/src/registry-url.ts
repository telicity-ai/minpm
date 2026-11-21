export type RegistryBaseResult = { ok: true; base: URL } | { ok: false; reason: string };

/**
 * Public registry URL. The operator sets it with `REGISTRY_URL`, which may include a subpath (`https://example.com/npm/`).
 * When empty, the request origin is used. Every URL returned to the client, including dist.tarball, is based on this address.
 * The returned base pathname always ends with `/`.
 */
export function resolveRegistryBase(configured: string | undefined, requestUrl: URL): RegistryBaseResult {
  if (!configured) {
    return { ok: true, base: new URL("/", requestUrl) };
  }
  let base: URL;
  try {
    base = new URL(configured);
  } catch {
    return { ok: false, reason: "REGISTRY_URL is not a valid URL" };
  }
  const isHttp = base.protocol === "https:" || base.protocol === "http:";
  if (!isHttp || base.search || base.hash || base.username || base.password) {
    return { ok: false, reason: "REGISTRY_URL must be an http(s) URL without query, fragment or credentials" };
  }
  if (!base.pathname.endsWith("/")) {
    base.pathname += "/";
  }
  return { ok: true, base };
}

/** Strips the base path from the encoded raw pathname. Null if the path is outside the base. */
export function stripBasePath(base: URL, rawPathname: string): string | null {
  const prefix = base.pathname;
  return rawPathname.startsWith(prefix) ? rawPathname.slice(prefix.length - 1) : null;
}

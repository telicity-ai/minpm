export type RegistryBaseResult = { ok: true; base: URL } | { ok: false; reason: string };

/**
 * 레지스트리 공개 주소. 운영자가 `REGISTRY_URL`로 정하며 하위 경로(`https://example.com/npm/`)도 쓸 수 있다.
 * 비어 있으면 요청 origin을 쓴다. dist.tarball 등 클라이언트에 돌려주는 URL은 모두 이 주소를 기준으로 만든다.
 * 반환하는 base의 pathname은 항상 `/`로 끝난다.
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

/** 인코딩된 원본 pathname에서 base 경로를 떼어 낸다. base 밖의 경로면 null. */
export function stripBasePath(base: URL, rawPathname: string): string | null {
  const prefix = base.pathname;
  return rawPathname.startsWith(prefix) ? rawPathname.slice(prefix.length - 1) : null;
}

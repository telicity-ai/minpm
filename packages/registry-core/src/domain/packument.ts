/**
 * npm packument 모양 (§4.2). 필요한 필드만 타입으로 고정하고 나머지는 클라이언트가 보낸 manifest를 그대로 둔다.
 * `dist.tarball`은 저장하지 않고 조회할 때마다 `tarballUrl()`로 만든다 (§3.1).
 */
export interface VersionDist {
  /** SRI SHA-512 */
  integrity: string;
  /** hex SHA-1 */
  shasum: string;
  tarball: string;
}

export type VersionManifestDoc = Record<string, unknown> & { name: string; version: string; dist: VersionDist };

/** 전체 packument */
export interface Packument {
  name: string;
  "dist-tags": Record<string, string>;
  versions: Record<string, VersionManifestDoc>;
  /** 버전 → ISO 게시 시각, 그리고 `created`, `modified` */
  time: Record<string, string>;
}

/** `Accept: application/vnd.npm.install-v1+json` 응답 (설치에 필요한 필드만) */
export interface AbbreviatedPackument {
  name: string;
  "dist-tags": Record<string, string>;
  versions: Record<string, VersionManifestDoc>;
  modified: string;
}

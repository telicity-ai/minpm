import type { PackageName } from "./package-name.ts";
import { tarballUrl } from "./tarball.ts";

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

/** 저장소 포트의 값을 구조적으로 받는다. domain은 storage-ports를 import하지 않는다. */
interface VersionSource {
  version: string;
  blob: { integrity: string; shasum: string };
  manifest: Record<string, unknown>;
  publishedAt: Date;
}

interface PackageSource {
  createdAt: Date;
  updatedAt: Date;
  versions: readonly VersionSource[];
  distTags: Record<string, string>;
}

/** 저장된 manifest에 name·version·dist를 덮어쓴다. 저장된 manifest의 dist는 통째로 버린다 (§3.1). */
export function buildVersionManifest(registryUrl: URL, pkg: PackageName, record: VersionSource): VersionManifestDoc {
  return {
    ...record.manifest,
    name: pkg.name,
    version: record.version,
    dist: {
      integrity: record.blob.integrity,
      shasum: record.blob.shasum,
      tarball: tarballUrl(registryUrl, pkg, record.version),
    },
  };
}

function buildVersions(registryUrl: URL, pkg: PackageName, source: PackageSource): Record<string, VersionManifestDoc> {
  const versions: Record<string, VersionManifestDoc> = {};
  for (const record of source.versions) {
    versions[record.version] = buildVersionManifest(registryUrl, pkg, record);
  }
  return versions;
}

export function buildPackument(registryUrl: URL, pkg: PackageName, source: PackageSource): Packument {
  const time: Record<string, string> = {
    created: source.createdAt.toISOString(),
    modified: source.updatedAt.toISOString(),
  };
  for (const record of source.versions) {
    time[record.version] = record.publishedAt.toISOString();
  }
  return {
    name: pkg.name,
    "dist-tags": { ...source.distTags },
    versions: buildVersions(registryUrl, pkg, source),
    time,
  };
}

/** npm registry abbreviated metadata 형식이 버전마다 남기는 필드 */
const ABBREVIATED_VERSION_FIELDS = [
  "name",
  "version",
  "deprecated",
  "dependencies",
  "optionalDependencies",
  "devDependencies",
  "bundleDependencies",
  "bundledDependencies",
  "peerDependencies",
  "peerDependenciesMeta",
  "acceptDependencies",
  "bin",
  "directories",
  "dist",
  "engines",
  "cpu",
  "os",
  "libc",
  "funding",
  "_hasShrinkwrap",
] as const;

const INSTALL_SCRIPTS = ["preinstall", "install", "postinstall"] as const;

function hasInstallScript(manifest: Record<string, unknown>): boolean {
  if (manifest.hasInstallScript === true) {
    return true;
  }
  const scripts = manifest.scripts;
  if (typeof scripts !== "object" || scripts === null) {
    return false;
  }
  return INSTALL_SCRIPTS.some((name) => Object.hasOwn(scripts, name));
}

function abbreviateVersion(doc: VersionManifestDoc): VersionManifestDoc {
  const out: Record<string, unknown> = {};
  for (const field of ABBREVIATED_VERSION_FIELDS) {
    if (Object.hasOwn(doc, field) && doc[field] !== undefined) {
      out[field] = doc[field];
    }
  }
  if (hasInstallScript(doc)) {
    out.hasInstallScript = true;
  }
  return out as VersionManifestDoc;
}

export function buildAbbreviatedPackument(
  registryUrl: URL,
  pkg: PackageName,
  source: PackageSource,
): AbbreviatedPackument {
  const versions: Record<string, VersionManifestDoc> = {};
  for (const [version, doc] of Object.entries(buildVersions(registryUrl, pkg, source))) {
    versions[version] = abbreviateVersion(doc);
  }
  return {
    name: pkg.name,
    "dist-tags": { ...source.distTags },
    versions,
    modified: source.updatedAt.toISOString(),
  };
}

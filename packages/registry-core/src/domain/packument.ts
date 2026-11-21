import type { PackageName } from "./package-name.ts";
import { tarballUrl } from "./tarball.ts";

/**
 * npm packument shape (§4.2). Only the fields we need are fixed in the type; the rest of the client manifest is kept as sent.
 * `dist.tarball` is not stored; it is built with `tarballUrl()` on every read (§3.1).
 */
export interface VersionDist {
  /** SRI SHA-512 */
  integrity: string;
  /** hex SHA-1 */
  shasum: string;
  tarball: string;
}

export type VersionManifestDoc = Record<string, unknown> & { name: string; version: string; dist: VersionDist };

/** Full packument */
export interface Packument {
  name: string;
  "dist-tags": Record<string, string>;
  versions: Record<string, VersionManifestDoc>;
  /** Version to ISO publish time, plus `created` and `modified` */
  time: Record<string, string>;
}

/** `Accept: application/vnd.npm.install-v1+json` response (only the fields needed to install) */
export interface AbbreviatedPackument {
  name: string;
  "dist-tags": Record<string, string>;
  versions: Record<string, VersionManifestDoc>;
  modified: string;
}

/** Accepts storage-port values structurally. domain does not import storage-ports. */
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

/** Overwrites name, version, and dist on the stored manifest. The stored manifest's dist is dropped entirely (§3.1). */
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

/** Fields the npm registry abbreviated metadata format keeps on each version */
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

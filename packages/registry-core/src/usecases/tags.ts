import { notImplemented } from "../domain/errors.ts";
import type { PackageName } from "../domain/package-name.ts";
import type { RegistryDeps } from "./deps.ts";

/**
 * Changing dist-tags is M2 scope (docs/plan/m1.md). In M1 only `latest` is recorded, by the publish usecase at publish time.
 * A dist-tag may point only at an AVAILABLE version (INV-3). The version itself is immutable.
 * Missing package is RegistryError 404, a target version that is not AVAILABLE is 404, and a tag name that is valid SemVer is 400 (npm rule).
 */
export async function listDistTags(_deps: RegistryDeps, _pkg: PackageName): Promise<Record<string, string>> {
  throw notImplemented("dist-tag list");
}

export async function setDistTag(
  _deps: RegistryDeps,
  _pkg: PackageName,
  _tag: string,
  _version: string,
): Promise<void> {
  throw notImplemented("dist-tag set");
}

export async function removeDistTag(_deps: RegistryDeps, _pkg: PackageName, _tag: string): Promise<void> {
  throw notImplemented("dist-tag remove");
}

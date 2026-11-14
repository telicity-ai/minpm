import { notImplemented } from "../domain/errors.ts";
import type { PackageName } from "../domain/package-name.ts";
import type { RegistryDeps } from "./deps.ts";

/** dist-tag는 AVAILABLE 버전만 가리킬 수 있다 (INV-3). 버전 자체는 불변이다. */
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

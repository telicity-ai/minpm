import { notImplemented } from "../domain/errors.ts";
import type { PackageName } from "../domain/package-name.ts";
import type { RegistryDeps } from "./deps.ts";

/**
 * dist-tag 변경은 M2 범위다 (docs/plan/m1.md). M1에서는 게시 시 `latest`만 publish usecase가 기록한다.
 * dist-tag는 AVAILABLE 버전만 가리킬 수 있다 (INV-3). 버전 자체는 불변이다.
 * 패키지가 없으면 RegistryError 404, 대상 버전이 AVAILABLE이 아니면 404, 태그 이름이 유효한 SemVer이면 400 (npm 규칙).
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

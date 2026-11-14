import { type PackageName, parsePackageName } from "../src/domain/package-name.ts";

/** 테스트 픽스처용. 브랜드 타입이라 리터럴로는 만들 수 없으므로 실제 검증을 거친다. */
export function pkgName(raw: string): PackageName {
  const parsed = parsePackageName(raw, "read");
  if (!parsed.ok) {
    throw new Error(`invalid test fixture name: ${raw}`);
  }
  return parsed.value;
}

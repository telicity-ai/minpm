import { InMemoryAuthStore, InMemoryBlobStore, InMemoryMetadataStore } from "@minpm/protocol-tests/memory";
import { type PackageName, parsePackageName } from "../src/domain/package-name.ts";
import type { AuthDeps, RegistryDeps } from "../src/usecases/deps.ts";

/** 테스트 픽스처용. 브랜드 타입이라 리터럴로는 만들 수 없으므로 실제 검증을 거친다. */
export function pkgName(raw: string): PackageName {
  const parsed = parsePackageName(raw, "read");
  if (!parsed.ok) {
    throw new Error(`invalid test fixture name: ${raw}`);
  }
  return parsed.value;
}

/** usecase 테스트용 저장소 포트. 실제 D1·R2 어댑터 없이 in-memory 구현으로 조립한다. */
export function createMemoryDeps(now: () => Date = () => new Date("2026-01-01T00:00:00.000Z")): RegistryDeps {
  return { blobs: new InMemoryBlobStore(), metadata: new InMemoryMetadataStore(), now };
}

/** 인증 테스트용 포트. `tokens.add()`로 토큰 레코드를 심는다. */
export function createMemoryAuthDeps(pepper = "test-pepper"): AuthDeps & { tokens: InMemoryAuthStore } {
  return { tokens: new InMemoryAuthStore(), pepper };
}

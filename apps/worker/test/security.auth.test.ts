import { describe, it } from "vitest";

/** 권한 매트릭스 (§10.2, NFR-03). 소유: F3(auth). `auth-gate.test.ts`와 함께 인증 구현 때 실제 테스트로 바꾼다. */
describe("access control (INV-4)", () => {
  it.todo("토큰 누락 시 packument·version·tarball을 모두 401로 차단한다");
  it.todo("만료된 토큰을 거부한다");
  it.todo("회수된 토큰은 즉시 거부한다");
  it.todo("read 토큰으로 publish·dist-tag 변경을 거부한다");
  it.todo("package scope allowlist 밖의 패키지를 거부한다");
});

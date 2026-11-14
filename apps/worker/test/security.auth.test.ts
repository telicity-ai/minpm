import { describe, it } from "vitest";

/** 권한 매트릭스와 입력 공격 (§10.2, NFR-03). M1 인증 구현과 함께 채운다. */
describe("access control (INV-4)", () => {
  it.todo("토큰 누락 시 packument·version·tarball을 모두 401로 차단한다");
  it.todo("만료된 토큰을 거부한다");
  it.todo("회수된 토큰은 즉시 거부한다");
  it.todo("read 토큰으로 publish·dist-tag 변경을 거부한다");
  it.todo("package scope allowlist 밖의 패키지를 거부한다");
});

describe("input hardening", () => {
  it.todo("과도한 JSON 중첩을 거부한다");
  it.todo("압축폭탄을 거부한다");
  it.todo("tar slip(경로 이탈)과 심볼릭 링크를 정책에 따라 거부한다");
  it.todo("8 MiB를 넘는 tarball을 413으로 거부한다");
});

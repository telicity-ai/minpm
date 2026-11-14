import { describe, it } from "vitest";

/** 입력 공격 (§10.2, NFR-03). 소유: F4(publish). publish 검증 구현과 함께 채운다. */
describe("input hardening", () => {
  it.todo("과도한 JSON 중첩을 거부한다");
  it.todo("압축폭탄을 거부한다");
  it.todo("tar slip(경로 이탈)과 심볼릭 링크를 정책에 따라 거부한다");
  it.todo("8 MiB를 넘는 tarball을 413으로 거부한다");
});

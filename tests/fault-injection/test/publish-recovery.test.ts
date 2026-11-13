import { describe, it } from "vitest";

/** 게시 트랜잭션 장애와 복구 (§5.2, §10.2, NFR-02). */
describe("publish concurrency", () => {
  it.todo("같은 package@version 동시 publish 100회에서 AVAILABLE은 1개만 생긴다 (INV-1)");
});

describe("failure points (§5.2)", () => {
  it.todo("검증 또는 예약 실패 → 4xx/409, R2 기록 없음");
  it.todo("R2 write 실패 → 5xx, STAGING 임대 만료 후 FAILED");
  it.todo("R2 완료 후 D1 commit 실패 → 5xx, reservation 재시도 또는 reconcile");
  it.todo("동일 버전 재게시 → 409, 원본 버전 불변");
  it.todo("commit 이후 응답 끊김 → 조회로 확인, overwrite 없음");
});

describe("reconcile", () => {
  it.todo("R2 성공 후 Worker 중단 시 임대 만료 STAGING을 복구한다");
  it.todo("참조 확인 전에는 blob을 삭제하지 않는다 (INV-6)");
});

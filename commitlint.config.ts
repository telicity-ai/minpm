// Conventional Commits 규칙. lefthook의 commit-msg 훅에서 검사한다.
export default {
  extends: ["@commitlint/config-conventional"],
  rules: {
    // scope는 워크스페이스 패키지 이름을 쓴다. 저장소 전체에 걸친 변경은 scope를 생략한다.
    "scope-enum": [
      2,
      "always",
      [
        "worker",
        "cli",
        "registry-core",
        "storage-ports",
        "storage-r2",
        "metadata-d1",
        "protocol-tests",
        "e2e",
        "fault-injection",
        "deps",
        "release",
      ],
    ],
  },
};

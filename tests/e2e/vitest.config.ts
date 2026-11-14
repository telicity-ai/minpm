import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // 레지스트리 기동과 실제 npm 호출이 있어 기본 5초로는 부족하다.
    testTimeout: 120_000,
    hookTimeout: 180_000,
    include: ["test/**/*.test.ts"],
  },
});

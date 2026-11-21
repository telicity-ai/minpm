import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Starting the registry and calling real npm exceeds the default 5s.
    testTimeout: 120_000,
    hookTimeout: 180_000,
    include: ["test/**/*.test.ts"],
  },
});

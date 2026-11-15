import { fileURLToPath } from "node:url";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

const migrationsDir = fileURLToPath(new URL("../../packages/metadata-d1/migrations", import.meta.url));

export default defineConfig(async () => ({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TOKEN_PEPPER: "test-pepper",
          TEST_MIGRATIONS: await readD1Migrations(migrationsDir),
        },
        // migration을 처음부터 단계별로 적용해 보는 빈 D1 (test/migration-0004.test.ts). setup이 건드리지 않는다.
        d1Databases: { MIGRATION_TEST_DB: "migration-test-db" },
      },
    }),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
  },
}));

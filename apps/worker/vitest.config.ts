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
        // Empty D1 that applies migrations from scratch, step by step (test/migration-0004.test.ts). Setup does not touch it.
        d1Databases: { MIGRATION_TEST_DB: "migration-test-db" },
      },
    }),
  ],
  test: {
    setupFiles: ["./test/apply-migrations.ts"],
  },
}));

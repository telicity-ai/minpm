declare namespace Cloudflare {
  interface Env {
    /** vitest.config.ts가 readD1Migrations()로 읽어 주입한다. */
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
    /** vitest.config.ts가 만든 빈 D1. migration 변환 테스트만 쓴다. */
    MIGRATION_TEST_DB: D1Database;
  }
}

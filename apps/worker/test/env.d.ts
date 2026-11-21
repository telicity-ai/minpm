declare namespace Cloudflare {
  interface Env {
    /** Injected by vitest.config.ts via readD1Migrations(). */
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
    /** Empty D1 created by vitest.config.ts. Used only by the migration conversion test. */
    MIGRATION_TEST_DB: D1Database;
  }
}

declare namespace Cloudflare {
  interface Env {
    /** vitest.config.ts가 readD1Migrations()로 읽어 주입한다. */
    TEST_MIGRATIONS: import("cloudflare:test").D1Migration[];
  }
}

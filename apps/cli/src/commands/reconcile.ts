import type { Command } from "commander";
import { notImplemented } from "../not-implemented.ts";

/** 임대가 만료된 STAGING 버전을 수동으로 재조정한다. Worker cron과 같은 동작이다 (§5.2). */
export function registerReconcile(program: Command): void {
  program
    .command("reconcile")
    .description("Recover or fail STAGING versions whose lease has expired")
    .requiredOption("--registry <url>", "registry URL")
    .option("--dry-run", "report only")
    .action(() => notImplemented("reconcile"));
}

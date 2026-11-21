import type { Command } from "commander";
import { notImplemented } from "../not-implemented.ts";

/** Manually reconciles STAGING versions whose lease has expired. Same behavior as the Worker cron (§5.2). */
export function registerReconcile(program: Command): void {
  program
    .command("reconcile")
    .description("Recover or fail STAGING versions whose lease has expired")
    .requiredOption("--registry <url>", "registry URL")
    .option("--dry-run", "report only")
    .action(() => notImplemented("reconcile"));
}

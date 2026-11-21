import type { Command } from "commander";
import { notImplemented } from "../not-implemented.ts";

/** TODO(M3): Check /-/ping, token validity, schema_version, and that R2 public access is disabled. */
export function registerDoctor(program: Command): void {
  program
    .command("doctor")
    .description("Check registry health and configuration")
    .requiredOption("--registry <url>", "registry URL")
    .action(() => notImplemented("doctor"));
}

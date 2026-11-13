import type { Command } from "commander";
import { notImplemented } from "../not-implemented.ts";

/** TODO(M3): /-/ping, 토큰 유효성, schema_version, R2 public 접근 비활성 여부를 점검한다. */
export function registerDoctor(program: Command): void {
  program
    .command("doctor")
    .description("Check registry health and configuration")
    .requiredOption("--registry <url>", "registry URL")
    .action(() => notImplemented("doctor"));
}

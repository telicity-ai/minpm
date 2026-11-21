import type { Command } from "commander";
import { notImplemented } from "../not-implemented.ts";

/**
 * Exports a D1 metadata dump and R2 blobs, and imports them into another account (§8.2).
 * After import, verifies version and blob integrity and rewrites metadata URLs for the new hostname.
 */
export function registerBackup(program: Command): void {
  const backup = program.command("backup").description("Export and import registry data");

  backup
    .command("export")
    .description("Export D1 metadata (jsonl) and R2 blobs")
    .requiredOption("--out <dir>", "output directory")
    .action(() => notImplemented("backup export"));

  backup
    .command("import")
    .description("Import an export into another Cloudflare account and verify integrity")
    .argument("<dir>", "export directory")
    .action(() => notImplemented("backup import"));
}

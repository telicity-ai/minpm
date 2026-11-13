import type { Command } from "commander";
import { notImplemented } from "../not-implemented.ts";

/**
 * D1 메타데이터 덤프와 R2 blob을 내보내고 다른 계정으로 가져온다 (§8.2).
 * 가져온 뒤에는 버전과 blob의 무결성을 검증하고 metadata URL을 새 hostname 기준으로 만든다.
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

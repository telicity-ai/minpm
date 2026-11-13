import type { Permission } from "@minpm/registry-core";
import { type Command, Option } from "commander";
import { notImplemented } from "../not-implemented.ts";

const PERMISSIONS: Permission[] = ["read", "publish", "admin"];

/**
 * 토큰 발급·조회·회수 (§6.1). `npm login` 웹 플로우 대신 이 명령으로 토큰을 발급한다 (§6.2).
 * 토큰 원문은 발급 시 한 번만 출력하고 D1에는 keyed hash만 저장한다.
 */
export function registerToken(program: Command): void {
  const token = program.command("token").description("Issue, list and revoke registry tokens");

  token
    .command("create")
    .description("Issue a new token (the secret is printed once)")
    .requiredOption("--label <label>", "human-readable label")
    .addOption(new Option("--permission <level>", "permission level").choices(PERMISSIONS).default("read"))
    .option("--scope <scope...>", "restrict to package scopes, e.g. @acme")
    .option("--expires-in <days>", "expire after N days")
    .action(() => notImplemented("token create"));

  token
    .command("list")
    .description("List tokens (secrets are never shown)")
    .action(() => notImplemented("token list"));

  token
    .command("revoke")
    .description("Revoke a token immediately")
    .argument("<id>", "token id")
    .action(() => notImplemented("token revoke"));
}

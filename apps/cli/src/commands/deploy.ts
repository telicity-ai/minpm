import type { Command } from "commander";
import { notImplemented } from "../not-implemented.ts";

/**
 * 사용자 소유 Cloudflare 계정에 레지스트리를 배포한다 (§8.1).
 *
 * TODO(M3):
 *   1. 사용자 Cloudflare 로그인/권한 확인 (운영자 자격증명은 쓰지 않는다)
 *   2. R2 bucket, D1 database, Worker 생성 또는 기존 자원 연결
 *   3. D1 migration 적용, TOKEN_PEPPER secret 주입
 *   4. bootstrap admin token을 로컬에 한 번만 출력
 *   5. /-/ping 확인, publish/install smoke test, 클라이언트 설정 예시 안내
 */
export function registerDeploy(program: Command): void {
  program
    .command("deploy")
    .description("Deploy the registry Worker, R2 bucket and D1 database to your Cloudflare account")
    .option("--name <worker>", "Worker name", "minpm-registry")
    .option("--bucket <name>", "R2 bucket name", "minpm-blobs")
    .option("--database <name>", "D1 database name", "minpm-metadata")
    .action(() => notImplemented("deploy"));
}

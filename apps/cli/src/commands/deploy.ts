import type { Command } from "commander";
import { notImplemented } from "../not-implemented.ts";

/**
 * Deploys the registry to a user-owned Cloudflare account (§8.1).
 *
 * TODO(M3):
 *   1. Confirm the user's Cloudflare login and permissions (do not use operator credentials)
 *   2. Create an R2 bucket, D1 database, and Worker, or attach existing resources
 *   3. Apply D1 migrations and inject the TOKEN_PEPPER secret
 *   4. Print the bootstrap admin token locally, once
 *   5. Check /-/ping, run a publish/install smoke test, and show a client config example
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

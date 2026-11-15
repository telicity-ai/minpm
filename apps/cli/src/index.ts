#!/usr/bin/env node
import { Command } from "commander";
import pkg from "../package.json" with { type: "json" };
import { registerBackup } from "./commands/backup.ts";
import { registerDeploy } from "./commands/deploy.ts";
import { registerDoctor } from "./commands/doctor.ts";
import { registerLogin } from "./commands/login.ts";
import { registerReconcile } from "./commands/reconcile.ts";
import { registerToken } from "./commands/token.ts";
import { registerTrust } from "./commands/trust.ts";

const program = new Command("minpm")
  .description("Self-hosted npm registry on your own Cloudflare account")
  .version(pkg.version);

registerDeploy(program);
registerLogin(program);
registerToken(program);
registerTrust(program);
registerBackup(program);
registerDoctor(program);
registerReconcile(program);

await program.parseAsync();

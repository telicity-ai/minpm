import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { Command } from "commander";

export interface WranglerResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export type RunWrangler = (args: string[]) => Promise<WranglerResult>;

/** An error safe to show the user as-is. Commands catch it, print only the message, and exit 1. */
export class CliError extends Error {}

/** Failure to start the wrangler process (missing executable, and so on). Nothing was written to D1. */
export class WranglerNotStartedError extends CliError {}

/** Walks up from cwd looking for `node_modules/.bin/wrangler`. null if absent (use wrangler on PATH). Does not download via npx. */
export function findLocalWrangler(startDir: string, exists: (path: string) => boolean = existsSync): string | null {
  const name = process.platform === "win32" ? "wrangler.cmd" : "wrangler";
  let dir = resolve(startDir);
  for (;;) {
    const candidate = join(dir, "node_modules", ".bin", name);
    if (exists(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** The child process (wrangler) does not need the pepper. Strip it so it cannot leak through the environment. */
export function envWithoutPepper(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { TOKEN_PEPPER: _pepper, ...rest } = env;
  return rest;
}

/** Runs wrangler with an argument array and no shell (blocks shell injection). */
export function runWranglerProcess(
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<WranglerResult> {
  const cwd = options.cwd ?? process.cwd();
  const executable = findLocalWrangler(cwd) ?? "wrangler";
  return new Promise((resolvePromise, reject) => {
    const child = spawn(executable, args, {
      cwd,
      env: envWithoutPepper(options.env ?? process.env),
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", (error: NodeJS.ErrnoException) => {
      reject(
        new WranglerNotStartedError(
          error.code === "ENOENT"
            ? "wrangler was not found. Install it (`npm i -D wrangler`) in this project or put it on PATH."
            : `Could not start wrangler: ${error.message}`,
        ),
      );
    });
    child.on("close", (code) => {
      resolvePromise({
        exitCode: code ?? 1,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

export interface D1Target {
  database: string;
  config?: string | undefined;
  local: boolean;
}

/** D1 target options shared by `minpm token` and `minpm trust`. */
export interface TargetOptions {
  database?: string;
  config?: string;
  local?: boolean;
}

const DEFAULT_DATABASE = "DB";
// A value starting with `-` can be parsed as a wrangler option, so database must look like an identifier and config rejects a leading `-`.
const DATABASE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]*$/;

export function targetOf(options: TargetOptions): D1Target {
  const database = options.database ?? DEFAULT_DATABASE;
  if (!DATABASE_NAME.test(database)) {
    throw new CliError(
      "--database must be a D1 database name, binding or id (letters, digits, '_' and '-', not starting with '-').",
    );
  }
  if (options.config?.startsWith("-")) {
    throw new CliError("--config must not start with '-'. Prefix relative paths with ./");
  }
  return { database, config: options.config, local: options.local === true };
}

export function withTargetOptions(command: Command): Command {
  return command
    .option("--database <name>", "D1 database name or binding for wrangler", DEFAULT_DATABASE)
    .option("--config <path>", "path to the wrangler config file")
    .option("--local", "use the local D1 instead of the remote one");
}

/** SQL builders throw Error on bad values such as control characters. Turn that into a user-input error. */
export function buildSql(build: () => string): string {
  try {
    return build();
  } catch (error) {
    throw new CliError(`Invalid value: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** Runs `wrangler d1 execute` and returns the `--json` result (an array of per-statement results). Failure is a CliError. */
export async function executeD1(run: RunWrangler, target: D1Target, sql: string): Promise<D1StatementResult[]> {
  const args = ["d1", "execute", target.database, target.local ? "--local" : "--remote", "--json"];
  if (target.config) args.push("--config", target.config);
  args.push("--command", sql);
  const result = await run(args);
  if (result.exitCode !== 0) {
    const detail = (result.stderr.trim() || result.stdout.trim() || "no output").slice(0, 2000);
    throw new CliError(`wrangler d1 execute failed (exit ${result.exitCode}):\n${detail}`);
  }
  return parseD1Json(result.stdout);
}

export interface D1StatementResult {
  results: Record<string, unknown>[];
}

/** wrangler may prefix a notice, so parsing starts at the first `[`. A different shape is a CliError. */
function parseD1Json(stdout: string): D1StatementResult[] {
  const start = stdout.indexOf("[");
  let parsed: unknown;
  try {
    parsed = JSON.parse(start >= 0 ? stdout.slice(start) : stdout);
  } catch {
    throw new CliError("wrangler did not return JSON output. Update wrangler and retry.");
  }
  if (!Array.isArray(parsed)) throw new CliError("Unexpected wrangler JSON output (expected an array).");
  return parsed.map((entry): D1StatementResult => {
    if (typeof entry !== "object" || entry === null) throw new CliError("Unexpected wrangler JSON output (bad entry).");
    const { results, success } = entry as { results?: unknown; success?: unknown };
    if (success === false) throw new CliError("wrangler reported a failed D1 statement.");
    const rows = Array.isArray(results)
      ? results.filter((r): r is Record<string, unknown> => typeof r === "object" && r !== null)
      : [];
    return { results: rows };
  });
}

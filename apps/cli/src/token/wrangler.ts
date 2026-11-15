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

/** 사용자에게 그대로 보여 줘도 되는 오류. 명령은 이 오류를 잡아 메시지만 출력하고 종료 코드 1로 끝낸다. */
export class CliError extends Error {}

/** wrangler 프로세스를 시작하지 못한 실패(실행 파일 없음 등). D1에는 아무것도 쓰이지 않았다. */
export class WranglerNotStartedError extends CliError {}

/** cwd에서 위로 올라가며 `node_modules/.bin/wrangler`를 찾는다. 없으면 null(PATH의 wrangler를 쓴다). npx로 내려받지 않는다. */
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

/** pepper는 자식 프로세스(wrangler)가 알 필요 없다. 환경 변수로 새어 나가지 않게 뺀다. */
export function envWithoutPepper(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const { TOKEN_PEPPER: _pepper, ...rest } = env;
  return rest;
}

/** shell 없이 인자 배열로 wrangler를 실행한다(셸 주입 차단). */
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

/** `minpm token`·`minpm trust`가 함께 쓰는 D1 대상 옵션. */
export interface TargetOptions {
  database?: string;
  config?: string;
  local?: boolean;
}

const DEFAULT_DATABASE = "DB";
// `-`로 시작하는 값은 wrangler가 옵션으로 해석할 수 있어 database는 식별자 형태만, config는 `-` 시작만 거부한다.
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

/** SQL 생성 함수는 제어 문자 등 잘못된 값에 Error를 던진다. 사용자 입력 오류로 바꿔 알린다. */
export function buildSql(build: () => string): string {
  try {
    return build();
  } catch (error) {
    throw new CliError(`Invalid value: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** `wrangler d1 execute`를 실행하고 `--json` 결과(문장별 결과 배열)를 돌려준다. 실패는 CliError. */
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

/** wrangler가 앞에 안내 문구를 붙일 수 있어 첫 `[`부터 파싱을 시도한다. 형태가 다르면 CliError. */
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

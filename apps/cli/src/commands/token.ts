import { readFile } from "node:fs/promises";
import { insertTokenSql, listTokensSql, revokeTokenSql, revokeTokensBySubjectSql } from "@minpm/metadata-d1/token-sql";
import { generateToken, type Permission, resolveTokenExpiry } from "@minpm/registry-core";
import { type Command, Option } from "commander";
import { relativeTime, renderTable, sanitizeText } from "../token/format.ts";
import {
  CliError,
  type D1Target,
  executeD1,
  type RunWrangler,
  runWranglerProcess,
  WranglerNotStartedError,
} from "../token/wrangler.ts";

const PERMISSIONS: Permission[] = ["read", "publish", "admin"];
const DEFAULT_DATABASE = "DB";

type TokenRecord = Parameters<typeof insertTokenSql>[0];

/** 명령이 바깥 세계에 닿는 지점을 모았다. 테스트는 가짜를 주입하고, 실제 실행은 `defaultDeps`를 쓴다. */
export interface TokenCommandDeps {
  runWrangler: RunWrangler;
  generateToken: typeof generateToken;
  resolveTokenExpiry: typeof resolveTokenExpiry;
  now(): Date;
  env: Record<string, string | undefined>;
  readFile(path: string): Promise<string>;
  stdout(text: string): void;
  stderr(text: string): void;
}

const defaultDeps: TokenCommandDeps = {
  runWrangler: runWranglerProcess,
  generateToken,
  resolveTokenExpiry,
  now: () => new Date(),
  env: process.env,
  readFile: (path) => readFile(path, "utf8"),
  stdout: (text) => {
    process.stdout.write(text);
  },
  stderr: (text) => {
    process.stderr.write(text);
  },
};

interface TargetOptions {
  database?: string;
  config?: string;
  local?: boolean;
}

interface CreateOptions extends TargetOptions {
  label: string;
  permission?: Permission;
  scope?: string[];
  expiresIn?: string;
  subject?: string;
  pepperFile?: string;
}

interface RevokeOptions extends TargetOptions {
  id?: string;
  subject?: string;
}

// `-`로 시작하는 값은 wrangler가 옵션으로 해석할 수 있어 database는 식별자 형태만, config는 `-` 시작만 거부한다.
const DATABASE_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]*$/;

function targetOf(options: TargetOptions): D1Target {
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

/** 오류를 `minpm token <name>: 메시지`로 출력하고 종료 코드 1로 바꾼다. 토큰 원문은 이 경로에 들어오지 않는다. */
async function guarded(name: string, deps: TokenCommandDeps, body: () => Promise<number>): Promise<number> {
  try {
    return await body();
  } catch (error) {
    deps.stderr(`minpm token ${name}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

/** SQL 생성 함수는 제어 문자 등 잘못된 값에 Error를 던진다. 사용자 입력 오류로 바꿔 알린다. */
function buildSql(build: () => string): string {
  try {
    return build();
  } catch (error) {
    throw new CliError(`Invalid value: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function readPepper(options: CreateOptions, deps: TokenCommandDeps): Promise<string> {
  let pepper: string | undefined;
  if (options.pepperFile !== undefined) {
    try {
      // 파일 끝의 줄바꿈 하나만 제거한다(편집기가 붙인 것). 그 밖의 공백은 pepper의 일부다.
      pepper = (await deps.readFile(options.pepperFile)).replace(/\r?\n$/, "");
    } catch {
      throw new CliError(`Cannot read the pepper file: ${options.pepperFile}`);
    }
  } else {
    pepper = deps.env.TOKEN_PEPPER;
  }
  if (!pepper)
    throw new CliError("TOKEN_PEPPER is not set. Set the TOKEN_PEPPER env var or pass --pepper-file <path>.");
  return pepper;
}

/** 빈 문자열(공백만 포함)은 거부한다. 값이 있으면 trim한 것을 쓴다. */
function parseSubject(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  const subject = value.trim();
  if (subject === "") throw new CliError("--subject must not be empty.");
  return subject;
}

function parseExpiresIn(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const days = Number(value);
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(days)) {
    throw new CliError("--expires-in must be a positive whole number of days.");
  }
  return days;
}

function parseScopes(scopes: string[] | undefined): string[] | null {
  if (scopes === undefined) return null;
  // 이름 형태(@, /) 검증은 registry-core 몫인데 공개 API에 scope 형식 검증 함수가 없어 빈 값 거부와 중복 제거만 한다.
  const cleaned = scopes.map((s) => s.trim());
  if (cleaned.length === 0 || cleaned.some((s) => s === "")) throw new CliError("--scope values must not be empty.");
  return [...new Set(cleaned)];
}

/** 토큰을 로컬에서 만들고 해시만 D1에 쓴다. 원문은 D1 쓰기가 성공한 뒤에만 stdout에 한 줄로 낸다. */
export async function createToken(options: CreateOptions, deps: TokenCommandDeps): Promise<number> {
  return guarded("create", deps, async () => {
    const target = targetOf(options);
    const label = options.label.trim();
    if (label === "") throw new CliError("--label must not be empty.");
    const permission = options.permission ?? "read";
    const subject = parseSubject(options.subject);
    const requestedDays = parseExpiresIn(options.expiresIn);
    const packageScopes = parseScopes(options.scope);
    const now = deps.now();
    const expiry = deps.resolveTokenExpiry(permission, requestedDays, now);
    if (!expiry.ok) throw new CliError(expiry.reason);
    const pepper = await readPepper(options, deps);

    const generated = await deps.generateToken(pepper);
    const record: TokenRecord = {
      publicId: generated.publicId,
      tokenHash: generated.tokenHash,
      label,
      subject: subject ?? null,
      issuedVia: "cli",
      permission,
      packageScopes,
      createdAt: now,
      expiresAt: expiry.expiresAt,
      revokedAt: null,
    };
    const sql = buildSql(() => insertTokenSql(record));
    try {
      await executeD1(deps.runWrangler, target, sql);
    } catch (error) {
      // 프로세스를 시작하지 못했다면 아무것도 쓰이지 않았으므로 안내 없이 그대로 알린다.
      if (error instanceof WranglerNotStartedError) throw error;
      // wrangler를 부른 뒤의 실패는 행이 이미 쓰였을 수 있다. 원문은 내지 않고 확인·회수 방법을 알린다.
      const reason = error instanceof Error ? error.message : String(error);
      throw new CliError(
        `${reason}\nThe token row ${generated.publicId} may have been written. Check with \`minpm token list\` and, if it exists, revoke it with \`minpm token revoke ${generated.publicId}\`.`,
      );
    }

    deps.stderr(
      [
        `Created token ${generated.publicId}`,
        `  label:      ${sanitizeText(label)}`,
        `  permission: ${permission}`,
        `  scopes:     ${packageScopes ? packageScopes.map(sanitizeText).join(", ") : "*"}`,
        `  expires:    ${expiry.expiresAt.toISOString()}`,
        "This token cannot be shown again. Store it now.",
        "",
      ].join("\n"),
    );
    deps.stdout(`${generated.token}\n`);
    return 0;
  });
}

function text(value: unknown): string {
  return typeof value === "string" ? sanitizeText(value) : "-";
}

function dateOf(value: unknown): Date | null {
  return typeof value === "number" && Number.isFinite(value) && !Number.isNaN(new Date(value).getTime())
    ? new Date(value)
    : null;
}

function scopesCell(value: unknown): { permission: string; scopes: string } {
  try {
    const parsed: unknown = JSON.parse(String(value));
    if (typeof parsed !== "object" || parsed === null) throw new Error("shape");
    const { permission, packageScopes } = parsed as { permission?: unknown; packageScopes?: unknown };
    const scopes =
      packageScopes === undefined || packageScopes === null
        ? "*"
        : Array.isArray(packageScopes) && packageScopes.every((s) => typeof s === "string")
          ? packageScopes.map(sanitizeText).join(",")
          : "?";
    return { permission: typeof permission === "string" ? sanitizeText(permission) : "?", scopes };
  } catch {
    return { permission: "?", scopes: "?" };
  }
}

/** 해시가 아닌 알려진 열만 골라 표로 낸다. */
export async function listTokens(options: TargetOptions, deps: TokenCommandDeps): Promise<number> {
  return guarded("list", deps, async () => {
    const target = targetOf(options);
    const [result] = await executeD1(deps.runWrangler, target, buildSql(listTokensSql));
    const rows = result?.results ?? [];
    if (rows.length === 0) {
      deps.stdout("No tokens.\n");
      return 0;
    }
    const now = deps.now();
    const table = rows.map((row) => {
      const expires = dateOf(row.expires_at);
      const created = dateOf(row.created_at);
      const status =
        row.revoked_at !== null && row.revoked_at !== undefined
          ? "revoked"
          : expires && expires <= now
            ? "expired"
            : expires
              ? "active"
              : "?";
      const { permission, scopes } = scopesCell(row.scopes_json);
      return [
        text(row.public_id),
        text(row.label),
        text(row.subject),
        permission,
        scopes,
        status,
        expires ? `${expires.toISOString()} (${relativeTime(expires, now)})` : "?",
        created ? created.toISOString() : "?",
      ];
    });
    deps.stdout(
      `${renderTable(["ID", "LABEL", "SUBJECT", "PERMISSION", "SCOPES", "STATUS", "EXPIRES", "CREATED"], table)}\n`,
    );
    return 0;
  });
}

/** 회수 SQL은 `RETURNING public_id`라 회수된 행이 `results`에 돌아온다(local·remote 동일). 그 행의 id를 모은다. */
function revokedIds(results: Awaited<ReturnType<typeof executeD1>>): string[] {
  return (results[0]?.results ?? []).map((row) => {
    if (typeof row.public_id !== "string")
      throw new CliError("Unexpected wrangler output: missing public_id in the revoked rows.");
    return row.public_id;
  });
}

export async function revokeTokens(options: RevokeOptions, deps: TokenCommandDeps): Promise<number> {
  return guarded("revoke", deps, async () => {
    const target = targetOf(options);
    const hasId = options.id !== undefined;
    const subject = parseSubject(options.subject);
    const hasSubject = subject !== undefined;
    if (hasId === hasSubject) throw new CliError("Give exactly one of <id> or --subject <subject>.");
    const now = deps.now();
    // SQL은 token-sql이 만든 그대로 실행한다. CLI는 덧붙이거나 고치지 않는다.
    const sql = buildSql(() =>
      hasId ? revokeTokenSql(options.id as string, now) : revokeTokensBySubjectSql(subject as string, now),
    );
    const ids = revokedIds(await executeD1(deps.runWrangler, target, sql));
    if (ids.length === 0) {
      deps.stderr("minpm token revoke: no matching unrevoked token.\n");
      return 1;
    }
    deps.stdout(`Revoked ${ids.length} token(s)\n`);
    if (hasSubject) for (const id of ids) deps.stdout(`  ${sanitizeText(id)}\n`);
    return 0;
  });
}

function withTargetOptions(command: Command): Command {
  return command
    .option("--database <name>", "D1 database name or binding for wrangler", DEFAULT_DATABASE)
    .option("--config <path>", "path to the wrangler config file")
    .option("--local", "use the local D1 instead of the remote one");
}

/**
 * 토큰 발급·조회·회수 (§6.1). `npm login` 웹 플로우 대신 이 명령으로 토큰을 발급한다 (§6.2).
 * 토큰 원문은 발급 시 한 번만 출력하고 D1에는 keyed hash만 저장한다. D1에는 `wrangler d1 execute`로 쓴다.
 */
export function registerToken(program: Command, deps: TokenCommandDeps = defaultDeps): void {
  const token = program.command("token").description("Issue, list and revoke registry tokens");

  withTargetOptions(token.command("create"))
    .description("Issue a new token (the secret is printed once to stdout)")
    .requiredOption("--label <label>", "human-readable label")
    .addOption(new Option("--permission <level>", "permission level").choices(PERMISSIONS).default("read"))
    .option("--scope <scope...>", "restrict to package scopes, e.g. @acme")
    .option("--expires-in <days>", "expire after N days (default depends on the permission)")
    .option("--subject <subject>", "subject recorded for the token (used by revoke --subject)")
    .option("--pepper-file <path>", "read TOKEN_PEPPER from a file instead of the TOKEN_PEPPER env var")
    .action(async (options: CreateOptions) => {
      process.exitCode = await createToken(options, deps);
    });

  withTargetOptions(token.command("list"))
    .description("List tokens (secrets are never shown)")
    .action(async (options: TargetOptions) => {
      process.exitCode = await listTokens(options, deps);
    });

  withTargetOptions(token.command("revoke"))
    .description("Revoke a token immediately, by id or by subject")
    .argument("[id]", "token id (public id)")
    .option("--subject <subject>", "revoke every unrevoked token of this subject")
    .action(async (id: string | undefined, options: RevokeOptions) => {
      process.exitCode = await revokeTokens({ ...options, id }, deps);
    });
}

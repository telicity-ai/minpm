import { readFile } from "node:fs/promises";
import { insertTokenSql, listTokensSql, revokeTokenSql, revokeTokensBySubjectSql } from "@minpm/metadata-d1/token-sql";
import { generateToken, type Permission, resolveTokenExpiry } from "@minpm/registry-core";
import { type Command, Option } from "commander";
import { relativeTime, renderTable, sanitizeText } from "../token/format.ts";
import {
  buildSql,
  CliError,
  executeD1,
  type RunWrangler,
  runWranglerProcess,
  type TargetOptions,
  targetOf,
  WranglerNotStartedError,
  withTargetOptions,
} from "../token/wrangler.ts";

const PERMISSIONS: Permission[] = ["read", "publish", "admin"];

type TokenRecord = Parameters<typeof insertTokenSql>[0];

/** Where the command touches the outside world. Tests inject fakes; a real run uses `defaultDeps`. */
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

/** Prints errors as `minpm token <name>: message` and turns them into exit code 1. Token plaintext never enters this path. */
async function guarded(name: string, deps: TokenCommandDeps, body: () => Promise<number>): Promise<number> {
  try {
    return await body();
  } catch (error) {
    deps.stderr(`minpm token ${name}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

async function readPepper(options: CreateOptions, deps: TokenCommandDeps): Promise<string> {
  let pepper: string | undefined;
  if (options.pepperFile !== undefined) {
    try {
      // Strip only one trailing newline (what an editor appends). Any other whitespace is part of the pepper.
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

/** Rejects an empty string (including whitespace-only). A present value is used after trim. */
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
  // Name shape (@, /) validation belongs to registry-core, but the public API has no scope-format check, so only reject empty values and dedupe.
  const cleaned = scopes.map((s) => s.trim());
  if (cleaned.length === 0 || cleaned.some((s) => s === "")) throw new CliError("--scope values must not be empty.");
  return [...new Set(cleaned)];
}

/** Creates the token locally and writes only the hash to D1. The plaintext is printed as one stdout line, and only after the D1 write succeeds. */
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
      grants: packageScopes === null ? null : { scopes: packageScopes, packages: [] },
      createdAt: now,
      expiresAt: expiry.expiresAt,
      revokedAt: null,
    };
    const sql = buildSql(() => insertTokenSql(record));
    try {
      await executeD1(deps.runWrangler, target, sql);
    } catch (error) {
      // If the process never started, nothing was written, so report it as-is with no extra guidance.
      if (error instanceof WranglerNotStartedError) throw error;
      // A failure after calling wrangler may mean the row was already written. Do not print the plaintext; say how to check and revoke.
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

/**
 * Package-restriction column. `all` is `*`; `listed` joins scopes (`@acme`) and packages (`@acme/ui`), or `(none)` when empty.
 * `grants_json` is the `[["scope","@acme"],["package","@acme/ui"]]` shape produced by `listTokensSql`. A different shape is `?`.
 */
function scopesCell(access: unknown, grantsJson: unknown): string {
  if (access === "all") return "*";
  if (access !== "listed") return "?";
  try {
    const parsed: unknown = JSON.parse(String(grantsJson));
    if (!Array.isArray(parsed)) return "?";
    const values: string[] = [];
    for (const entry of parsed) {
      if (!Array.isArray(entry) || (entry[0] !== "scope" && entry[0] !== "package") || typeof entry[1] !== "string") {
        return "?";
      }
      values.push(entry[1]);
    }
    return values.length === 0 ? "(none)" : values.sort().map(sanitizeText).join(",");
  } catch {
    return "?";
  }
}

/** Renders a table of the known non-hash columns only. */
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
      return [
        text(row.public_id),
        text(row.label),
        text(row.subject),
        typeof row.permission === "string" ? sanitizeText(row.permission) : "?",
        scopesCell(row.package_access, row.grants_json),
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

/** Revoke SQL uses `RETURNING public_id`, so revoked rows come back in `results` (local and remote alike). Collect those ids. */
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
    // Run the SQL exactly as token-sql built it. The CLI does not append to it or rewrite it.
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

/**
 * Issues, lists, and revokes tokens (§6.1). This command issues tokens instead of the `npm login` web flow (§6.2).
 * The token plaintext is printed once at issue time, and only a keyed hash is stored in D1. D1 is written with `wrangler d1 execute`.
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

import {
  deleteTrustedPublisherSql,
  insertTrustedPublisherSql,
  listTrustedPublishersSql,
} from "@minpm/metadata-d1/trust-sql";
import { MAX_TRUSTED_PUBLISHERS_PER_PACKAGE, parseGitHubTrustPolicy, parsePackageName } from "@minpm/registry-core";
import type { Command } from "commander";
import { renderTable, sanitizeText } from "../token/format.ts";
import {
  buildSql,
  CliError,
  executeD1,
  type RunWrangler,
  runWranglerProcess,
  type TargetOptions,
  targetOf,
  withTargetOptions,
} from "../token/wrangler.ts";

/** Where the command touches the outside world. Tests inject fakes. */
export interface TrustCommandDeps {
  runWrangler: RunWrangler;
  now(): Date;
  stdout(text: string): void;
  stderr(text: string): void;
}

const defaultDeps: TrustCommandDeps = {
  runWrangler: runWranglerProcess,
  now: () => new Date(),
  stdout: (text) => {
    process.stdout.write(text);
  },
  stderr: (text) => {
    process.stderr.write(text);
  },
};

interface AddOptions extends TargetOptions {
  package: string;
  github?: string;
  workflow?: string;
  environment?: string;
}

interface ListOptions extends TargetOptions {
  package?: string;
}

interface RemoveOptions extends TargetOptions {
  id: string;
}

async function guarded(name: string, deps: TrustCommandDeps, body: () => Promise<number>): Promise<number> {
  try {
    return await body();
  } catch (error) {
    deps.stderr(`minpm trust ${name}: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}

/** A publish target, so validate it with the new-package name rules. */
function packageNameOf(raw: string): string {
  const parsed = parsePackageName(raw, "publish");
  if (!parsed.ok) throw new CliError(`Invalid package name "${sanitizeText(raw)}": ${parsed.errors.join("; ")}`);
  return parsed.value.name;
}

/** Registers a trust policy (ADR-07 §4). The package does not have to exist yet. */
export async function addTrust(options: AddOptions, deps: TrustCommandDeps): Promise<number> {
  return guarded("add", deps, async () => {
    const target = targetOf(options);
    const packageName = packageNameOf(options.package);
    if (options.github === undefined) throw new CliError("--github <owner>/<repository> is required.");
    if (options.workflow === undefined) throw new CliError("--workflow <file.yml> is required.");
    const policy = parseGitHubTrustPolicy({
      repository: options.github,
      workflow: options.workflow,
      environment: options.environment,
    });
    if (!policy.ok) throw new CliError(`Invalid trusted publisher: ${policy.reason}.`);

    const sql = buildSql(() =>
      insertTrustedPublisherSql(
        { packageName, provider: "github", ...policy.value, createdAt: deps.now() },
        MAX_TRUSTED_PUBLISHERS_PER_PACKAGE,
      ),
    );
    let results: Awaited<ReturnType<typeof executeD1>>;
    try {
      results = await executeD1(deps.runWrangler, target, sql);
    } catch (error) {
      if (error instanceof CliError && /UNIQUE/i.test(error.message)) {
        throw new CliError(`This trusted publisher already exists for ${packageName}. See \`minpm trust list\`.`);
      }
      throw error;
    }
    const id = results[0]?.results[0]?.id;
    if (typeof id !== "number") {
      throw new CliError(
        `${packageName} already has ${MAX_TRUSTED_PUBLISHERS_PER_PACKAGE} trusted publishers. Remove one with \`minpm trust remove <id>\` first.`,
      );
    }
    const { owner, repository, workflow, environment } = policy.value;
    deps.stdout(
      [
        `Added trusted publisher ${id} for ${sanitizeText(packageName)}`,
        `  repository:  ${sanitizeText(`${owner}/${repository}`)}`,
        `  workflow:    ${sanitizeText(workflow)}`,
        `  environment: ${environment === null ? "(any)" : sanitizeText(environment)}`,
        "",
      ].join("\n"),
    );
    return 0;
  });
}

function cell(value: unknown): string {
  return typeof value === "string" ? sanitizeText(value) : "-";
}

export async function listTrust(options: ListOptions, deps: TrustCommandDeps): Promise<number> {
  return guarded("list", deps, async () => {
    const target = targetOf(options);
    const packageName = options.package === undefined ? undefined : packageNameOf(options.package);
    const [result] = await executeD1(
      deps.runWrangler,
      target,
      buildSql(() => listTrustedPublishersSql(packageName)),
    );
    const rows = result?.results ?? [];
    if (rows.length === 0) {
      deps.stdout("No trusted publishers.\n");
      return 0;
    }
    const table = rows.map((row) => {
      const created = typeof row.created_at === "number" ? new Date(row.created_at) : null;
      return [
        typeof row.id === "number" ? String(row.id) : "?",
        cell(row.package_name),
        cell(row.provider),
        typeof row.owner === "string" && typeof row.repository === "string"
          ? sanitizeText(`${row.owner}/${row.repository}`)
          : "?",
        cell(row.workflow),
        row.environment === null ? "(any)" : cell(row.environment),
        created !== null && !Number.isNaN(created.getTime()) ? created.toISOString() : "?",
      ];
    });
    deps.stdout(
      `${renderTable(["ID", "PACKAGE", "PROVIDER", "REPOSITORY", "WORKFLOW", "ENVIRONMENT", "CREATED"], table)}\n`,
    );
    return 0;
  });
}

export async function removeTrust(options: RemoveOptions, deps: TrustCommandDeps): Promise<number> {
  return guarded("remove", deps, async () => {
    const target = targetOf(options);
    if (!/^[1-9]\d*$/.test(options.id) || !Number.isSafeInteger(Number(options.id))) {
      throw new CliError("<id> must be a trusted publisher id from `minpm trust list`.");
    }
    const [result] = await executeD1(
      deps.runWrangler,
      target,
      buildSql(() => deleteTrustedPublisherSql(Number(options.id))),
    );
    const row = result?.results[0];
    if (row === undefined) {
      deps.stderr(`minpm trust remove: no trusted publisher with id ${options.id}.\n`);
      return 1;
    }
    deps.stdout(`Removed trusted publisher ${options.id} for ${cell(row.package_name)}\n`);
    // Removing a policy leaves tokens already issued (at most 15 minutes) in place (ADR-07 §5).
    deps.stderr(
      "Tokens already issued through this policy stay valid until they expire (15 minutes). Revoke them now with `minpm token revoke --subject <sub>`.\n",
    );
    return 0;
  });
}

/**
 * Manages trust policies for the CI OIDC exchange (ADR-07 §8). Same shape as an npmjs.com trusted publisher.
 * With a policy, that workflow's `npm publish` can publish the package without a long-lived token. Writes to D1 via `wrangler d1 execute`.
 */
export function registerTrust(program: Command, deps: TrustCommandDeps = defaultDeps): void {
  const trust = program
    .command("trust")
    .description("Manage trusted publishers for CI OIDC publishing (npm trusted publishing)");

  withTargetOptions(trust.command("add"))
    .description("Let a GitHub Actions workflow publish a package without a stored token")
    .argument("<package>", "package name, e.g. @acme/ui")
    .requiredOption("--github <owner/repository>", "GitHub repository that runs the workflow")
    .requiredOption("--workflow <file>", "workflow file name in .github/workflows, e.g. release.yml")
    .option("--environment <name>", "require this GitHub Actions environment")
    .action(async (pkg: string, options: Omit<AddOptions, "package">) => {
      process.exitCode = await addTrust({ ...options, package: pkg }, deps);
    });

  withTargetOptions(trust.command("list"))
    .description("List trusted publishers")
    .argument("[package]", "only this package")
    .action(async (pkg: string | undefined, options: Omit<ListOptions, "package">) => {
      process.exitCode = await listTrust({ ...options, ...(pkg === undefined ? {} : { package: pkg }) }, deps);
    });

  withTargetOptions(trust.command("remove"))
    .description("Remove a trusted publisher")
    .argument("<id>", "trusted publisher id from `minpm trust list`")
    .action(async (id: string, options: Omit<RemoveOptions, "id">) => {
      process.exitCode = await removeTrust({ ...options, id }, deps);
    });
}

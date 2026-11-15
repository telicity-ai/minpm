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

/** 명령이 바깥 세계에 닿는 지점. 테스트는 가짜를 주입한다. */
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

/** 게시 대상 이름이므로 신규 패키지 규칙으로 검증한다. */
function packageNameOf(raw: string): string {
  const parsed = parsePackageName(raw, "publish");
  if (!parsed.ok) throw new CliError(`Invalid package name "${sanitizeText(raw)}": ${parsed.errors.join("; ")}`);
  return parsed.value.name;
}

/** 신뢰 정책을 등록한다 (ADR-07 §4). 패키지가 아직 없어도 된다. */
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
    // 정책을 지워도 이미 발급한 토큰(최대 15분)은 남는다 (ADR-07 §5).
    deps.stderr(
      "Tokens already issued through this policy stay valid until they expire (15 minutes). Revoke them now with `minpm token revoke --subject <sub>`.\n",
    );
    return 0;
  });
}

/**
 * CI OIDC 교환의 신뢰 정책 관리 (ADR-07 §8). npmjs.com trusted publisher와 같은 모양이다.
 * 정책이 있으면 그 workflow의 `npm publish`가 장기 토큰 없이 그 패키지에 게시할 수 있다. D1에는 `wrangler d1 execute`로 쓴다.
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

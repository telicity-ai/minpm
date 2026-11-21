import {
  deleteTrustedPublisherSql,
  insertTrustedPublisherSql,
  listTrustedPublishersSql,
} from "@minpm/metadata-d1/trust-sql";
import { Command } from "commander";
import { describe, expect, it } from "vitest";
import { addTrust, listTrust, registerTrust, removeTrust, type TrustCommandDeps } from "../src/commands/trust.ts";
import type { WranglerResult } from "../src/token/wrangler.ts";

const NOW = new Date("2026-01-01T00:00:00.000Z");

const ok = (results: Record<string, unknown>[] = []) => ({ results, success: true, meta: { duration: 0 } });
const json = (...statements: ReturnType<typeof ok>[]) => JSON.stringify(statements);

function harness(wrangler: Partial<WranglerResult> = {}) {
  const calls: string[][] = [];
  const out: string[] = [];
  const err: string[] = [];
  const deps: TrustCommandDeps = {
    runWrangler: async (args) => {
      calls.push(args);
      return { exitCode: 0, stdout: json(ok()), stderr: "", ...wrangler };
    },
    now: () => NOW,
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
  };
  return { deps, calls, out: () => out.join(""), err: () => err.join("") };
}

const sqlOf = (calls: string[][]) => calls[0]?.[calls[0].indexOf("--command") + 1] ?? "";

describe("trust add", () => {
  it("runs the SQL trust-sql built from the validated values unchanged and reports the id", async () => {
    const h = harness({ stdout: json(ok([{ id: 3 }])) });
    const code = await addTrust(
      { package: "@acme/ui", github: "acme/ui", workflow: "release.yml", environment: "release" },
      h.deps,
    );
    expect(code).toBe(0);
    expect(h.calls[0]?.slice(0, 4)).toEqual(["d1", "execute", "DB", "--remote"]);
    expect(sqlOf(h.calls)).toBe(
      insertTrustedPublisherSql(
        {
          packageName: "@acme/ui",
          provider: "github",
          owner: "acme",
          repository: "ui",
          workflow: "release.yml",
          environment: "release",
          createdAt: NOW,
        },
        10,
      ),
    );
    expect(h.out()).toContain("Added trusted publisher 3 for @acme/ui");
    expect(h.out()).toContain("environment: release");
  });

  it("omitting environment is (any)", async () => {
    const h = harness({ stdout: json(ok([{ id: 1 }])) });
    expect(await addTrust({ package: "@acme/ui", github: "acme/ui", workflow: "release.yml" }, h.deps)).toBe(0);
    expect(sqlOf(h.calls)).toContain("'release.yml', NULL,");
    expect(h.out()).toContain("environment: (any)");
  });

  it.each([
    [
      "package name that does not match the publish rules",
      { package: "@acme/UI", github: "acme/ui", workflow: "release.yml" },
      /package name/,
    ],
    ["repository without an owner", { package: "@acme/ui", github: "ui", workflow: "release.yml" }, /repository/],
    [
      "workflow with a path",
      { package: "@acme/ui", github: "acme/ui", workflow: ".github/workflows/release.yml" },
      /workflow/,
    ],
    [
      "empty environment",
      { package: "@acme/ui", github: "acme/ui", workflow: "release.yml", environment: "" },
      /environment/,
    ],
  ])("rejects %s without calling wrangler", async (_name, options, message) => {
    const h = harness();
    expect(await addTrust(options, h.deps)).toBe(1);
    expect(h.calls).toHaveLength(0);
    expect(h.err()).toMatch(message);
  });

  it("reports failure when the cap inserts no row", async () => {
    const h = harness({ stdout: json(ok([])) });
    expect(await addTrust({ package: "@acme/ui", github: "acme/ui", workflow: "release.yml" }, h.deps)).toBe(1);
    expect(h.err()).toContain("already has 10 trusted publishers");
  });

  it("turns a duplicate policy (UNIQUE) into a readable message", async () => {
    const h = harness({ exitCode: 1, stderr: "UNIQUE constraint failed: trusted_publishers.package_name" });
    expect(await addTrust({ package: "@acme/ui", github: "acme/ui", workflow: "release.yml" }, h.deps)).toBe(1);
    expect(h.err()).toContain("already exists for @acme/ui");
  });
});

describe("trust list", () => {
  const row = (over: Record<string, unknown> = {}) => ({
    id: 1,
    package_name: "@acme/ui",
    provider: "github",
    owner: "acme",
    repository: "ui",
    workflow: "release.yml",
    environment: null,
    created_at: NOW.getTime(),
    ...over,
  });

  it("prints a table and replaces control characters", async () => {
    const h = harness({ stdout: json(ok([row(), row({ id: 2, environment: "re\u001b[31mlease" })])) });
    expect(await listTrust({}, h.deps)).toBe(0);
    expect(sqlOf(h.calls)).toBe(listTrustedPublishersSql());
    const lines = h.out().split("\n");
    expect(lines[0]).toMatch(/^ID\s+PACKAGE\s+PROVIDER\s+REPOSITORY\s+WORKFLOW\s+ENVIRONMENT\s+CREATED/);
    expect(lines[1]).toMatch(/^1\s+@acme\/ui\s+github\s+acme\/ui\s+release\.yml\s+\(any\)\s+2026-01-01T00:00:00\.000Z/);
    expect(lines[2]).toContain("re?[31mlease");
  });

  it("with a package, queries only that package, and reports when there are none", async () => {
    const h = harness();
    expect(await listTrust({ package: "@acme/ui" }, h.deps)).toBe(0);
    expect(sqlOf(h.calls)).toBe(listTrustedPublishersSql("@acme/ui"));
    expect(h.out()).toBe("No trusted publishers.\n");
  });
});

describe("trust remove", () => {
  it("removes it and says how to revoke tokens already issued", async () => {
    const h = harness({ stdout: json(ok([{ id: 4, package_name: "@acme/ui" }])) });
    expect(await removeTrust({ id: "4" }, h.deps)).toBe(0);
    expect(sqlOf(h.calls)).toBe(deleteTrustedPublisherSql(4));
    expect(h.out()).toBe("Removed trusted publisher 4 for @acme/ui\n");
    expect(h.err()).toContain("minpm token revoke --subject");
  });

  it("a missing id fails, and a non-numeric id does not call wrangler", async () => {
    const missing = harness();
    expect(await removeTrust({ id: "9" }, missing.deps)).toBe(1);
    expect(missing.err()).toContain("no trusted publisher with id 9");
    for (const id of ["0", "-1", "1.5", "1 OR 1=1", "abc"]) {
      const bad = harness();
      expect(await removeTrust({ id }, bad.deps), id).toBe(1);
      expect(bad.calls, id).toHaveLength(0);
    }
  });
});

describe("command registration", () => {
  async function run(args: string[], h: ReturnType<typeof harness>) {
    const program = new Command().exitOverride();
    registerTrust(program, h.deps);
    process.exitCode = 0;
    await program.parseAsync(["node", "minpm", "trust", ...args]);
    const code = process.exitCode;
    process.exitCode = 0;
    return code;
  }

  it("add <package> --github --workflow --environment --local", async () => {
    const h = harness({ stdout: json(ok([{ id: 1 }])) });
    const code = await run(
      ["add", "@acme/ui", "--github", "acme/ui", "--workflow", "release.yml", "--environment", "prod", "--local"],
      h,
    );
    expect(code).toBe(0);
    expect(h.calls[0]?.slice(0, 4)).toEqual(["d1", "execute", "DB", "--local"]);
    expect(sqlOf(h.calls)).toContain("'@acme/ui', 'github', 'acme', 'ui', 'release.yml', 'prod'");
  });

  it("list [package], remove <id>", async () => {
    const list = harness();
    expect(await run(["list", "@acme/ui"], list)).toBe(0);
    expect(sqlOf(list.calls)).toContain("WHERE package_name = '@acme/ui'");
    const remove = harness({ stdout: json(ok([{ id: 2, package_name: "@acme/ui" }])) });
    expect(await run(["remove", "2"], remove)).toBe(0);
  });
});

// Publishes the public packages to npm (`bun run release`). The procedure is in docs/operations/release.md.
//
// `changeset publish` calls `npm publish` as-is and cannot resolve `workspace:` or `catalog:` dependencies.
// So build a tarball with `bun pm pack` (Bun rewrites them to real versions) and publish that tarball with `npm publish`.
// The target registry is the npm config of wherever this runs (the `@minpm:registry` and auth lines in `.npmrc`).
// Versions already on that registry are skipped, so it is safe to run more than once.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Dependency order. Earlier packages must be published before later ones can be installed.
const PACKAGES = [
  "packages/storage-ports",
  "packages/registry-core",
  "packages/storage-r2",
  "packages/metadata-d1",
  "apps/worker",
  "apps/cli",
];

const root = resolve(import.meta.dirname, "..");
const dryRun = process.argv.includes("--dry-run");

function run(command: string, args: string[], cwd = root): string {
  return execFileSync(command, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
}

function isPublished(name: string, version: string): boolean {
  try {
    const out = execFileSync("npm", ["view", `${name}@${version}`, "version", "--json"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return out.trim() !== "";
  } catch (error) {
    const stderr = String((error as { stderr?: unknown }).stderr ?? "");
    if (stderr.includes("E404")) return false;
    throw error;
  }
}

// An unresolved workspace: or catalog: dependency left in the tarball makes the package uninstallable.
function assertResolvedDependencies(tarball: string): void {
  const manifest = JSON.parse(run("tar", ["-xOzf", tarball, "package/package.json"]));
  for (const field of ["dependencies", "peerDependencies", "optionalDependencies"]) {
    for (const [dep, range] of Object.entries(manifest[field] ?? {})) {
      if (typeof range === "string" && /^(workspace|catalog):/.test(range)) {
        throw new Error(`${manifest.name}: ${field}.${dep} is still "${range}" in ${tarball}`);
      }
    }
  }
}

run("bun", ["run", "--filter", "@minpm/cli", "build"]);

const out = mkdtempSync(join(tmpdir(), "minpm-release-"));
try {
  for (const dir of PACKAGES) {
    const cwd = join(root, dir);
    const { name, version } = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8"));
    if (isPublished(name, version)) {
      console.log(`skip ${name}@${version} (already on npm)`);
      continue;
    }
    const destination = join(out, dir.replaceAll("/", "-"));
    run("bun", ["pm", "pack", "--destination", destination, "--quiet"], cwd);
    const [file] = readdirSync(destination).filter((entry) => entry.endsWith(".tgz"));
    if (!file) throw new Error(`${name}: bun pm pack produced no tarball`);
    const tarball = join(destination, file);
    assertResolvedDependencies(tarball);

    const args = ["publish", tarball];
    if (dryRun) args.push("--dry-run");
    execFileSync("npm", args, { cwd: root, stdio: "inherit" });
    console.log(`${dryRun ? "would publish" : "published"} ${name}@${version}`);
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}

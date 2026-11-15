// 공개 패키지를 npm에 올린다 (`bun run release`). 절차는 docs/operations/release.md.
//
// `changeset publish`는 `npm publish`를 그대로 불러서 `workspace:`·`catalog:` 의존성을 풀지 못한다.
// 그래서 `bun pm pack`으로 tarball을 만들고(이때 Bun이 실제 버전으로 바꾼다) 그 tarball을 `npm publish`로 올린다.
// npm에 이미 있는 버전은 건너뛰므로 여러 번 실행해도 된다.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// 의존 순서. 앞의 패키지가 먼저 올라가야 뒤의 패키지를 설치할 수 있다.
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
// GitHub Actions에서는 trusted publishing(OIDC)으로 올리고 provenance를 붙인다.
const provenance = process.env.GITHUB_ACTIONS === "true";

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

// 풀리지 않은 workspace:·catalog: 의존성이 tarball에 남으면 설치할 수 없는 패키지가 된다.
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

    const args = ["publish", tarball, "--access", "public"];
    if (provenance) args.push("--provenance");
    if (dryRun) args.push("--dry-run");
    execFileSync("npm", args, { cwd: root, stdio: "inherit" });
    // changesets/action이 이 줄로 게시된 패키지를 알아본다.
    console.log(`New tag: ${name}@${version}`);
  }
} finally {
  rmSync(out, { recursive: true, force: true });
}

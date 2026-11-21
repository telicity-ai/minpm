import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/**
 * E2E harness for the real npm client.
 *
 * - Registry: `wrangler dev` (local D1 and R2) from a wrangler.jsonc in a temp directory. Does not use `apps/worker/.wrangler`.
 * - Tokens: issued by the real CLI (`minpm token create`).
 * - Isolation: child processes get only an allowlisted env, and HOME, npm config, and cache point at temp paths.
 *   The user's ~/.npmrc, the parent process's npm_config_* and NODE_AUTH_TOKEN, and Cloudflare credentials are not visible.
 * - Secrets (pepper and tokens) are only values this run created, and they are masked in output and error messages.
 */

const E2E_DIR = resolve(import.meta.dirname, "../..");
const REPO = resolve(E2E_DIR, "../..");
const WRANGLER_BIN = join(E2E_DIR, "node_modules/wrangler/bin/wrangler.js");
const TSX_BIN = join(E2E_DIR, "node_modules/tsx/dist/cli.mjs");
const CLI_ENTRY = join(REPO, "apps/cli/src/index.ts");

export interface RunResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

class RunError extends Error {}

export interface Registry {
  readonly root: string;
  readonly port: number;
  readonly url: string;
  readonly origin: string;
  /** Replaces secrets with `***`. */
  mask(text: string): string;
  /** Issues a token with the real CLI. */
  createToken(options: {
    label: string;
    permission: "read" | "publish" | "admin";
    scopes?: string[];
  }): Promise<IssuedToken>;
  revokeToken(id: string): Promise<void>;
  /** npm invocation aimed only at this registry. A null token sends no auth header. */
  /** `env` is merged into the allowlisted environment (for example, a CI OIDC stand-in). */
  npm(
    args: string[],
    options: { cwd: string; token: string | null; cache?: string; env?: Record<string, string> },
  ): Promise<RunResult>;
  /** Creates a temp directory (under the registry root). */
  mkdir(name: string): Promise<string>;
  /** Tail of the wrangler dev log (masked). */
  logTail(): string;
  stop(): Promise<void>;
}

export interface IssuedToken {
  id: string;
  token: string;
  label: string;
}

/** Allowlisted environment. Does not pass npm_config_*, NODE_AUTH_TOKEN, CLOUDFLARE_*, TOKEN_PEPPER, and the like. */
function cleanEnv(root: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ["PATH", "LANG", "LC_ALL", "TZ", "SYSTEMROOT", "TMPDIR"]) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  Object.assign(env, {
    HOME: join(root, "home"),
    XDG_CONFIG_HOME: join(root, "home/.config"),
    XDG_CACHE_HOME: join(root, "home/.cache"),
    XDG_DATA_HOME: join(root, "home/.local/share"),
    WRANGLER_SEND_METRICS: "false",
    WRANGLER_LOG_PATH: join(root, "logs"),
    CI: "1",
    NO_COLOR: "1",
    ...extra,
  });
  return env;
}

function run(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; timeoutMs: number },
): Promise<RunResult> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { cwd: options.cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (c: Buffer) => out.push(c));
    child.stderr.on("data", (c: Buffer) => err.push(c));
    const timer = setTimeout(() => child.kill("SIGKILL"), options.timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({
        code,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

function freePort(): Promise<number> {
  return new Promise((resolvePromise, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close(() => resolvePromise(port));
    });
  });
}

function portIsOpen(port: number): Promise<boolean> {
  return new Promise((resolvePromise) => {
    const socket = connect({ port, host: "127.0.0.1" });
    socket.once("connect", () => {
      socket.destroy();
      resolvePromise(true);
    });
    socket.once("error", () => resolvePromise(false));
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Reads compatibility_date from apps/worker/wrangler.jsonc (so config always uses that date). */
async function compatibilityDate(): Promise<string> {
  const text = await readFile(join(REPO, "apps/worker/wrangler.jsonc"), "utf8");
  const match = /"compatibility_date"\s*:\s*"(\d{4}-\d{2}-\d{2})"/.exec(text);
  if (!match?.[1]) throw new RunError("compatibility_date not found in apps/worker/wrangler.jsonc");
  return match[1];
}

async function waitForReady(url: string, child: ChildProcess, exited: () => boolean, tail: () => string) {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (exited()) throw new RunError(`wrangler dev exited before it was ready.\n${tail()}`);
    try {
      const response = await fetch(`${url}-/ping`, { signal: AbortSignal.timeout(2000) });
      if (response.status === 200) return;
    } catch {
      // Not ready yet.
    }
    await sleep(250);
  }
  child.kill("SIGKILL");
  throw new RunError(`wrangler dev was not ready within 60s.\n${tail()}`);
}

export async function startRegistry(): Promise<Registry> {
  const root = await mkdtemp(join(tmpdir(), "minpm-e2e-"));
  const secrets = new Set<string>();
  const mask = (text: string) => {
    let masked = text;
    for (const secret of secrets) masked = masked.split(secret).join("***");
    return masked.replace(/\bminpm_[A-Za-z0-9_-]{8,}/g, "***");
  };

  let child: ChildProcess | undefined;
  let exited = false;
  const logs: string[] = [];
  const cleanup = async () => {
    await rm(root, { recursive: true, force: true });
  };

  try {
    for (const dir of ["home", "logs", "npm-rc", "projects"]) await mkdir(join(root, dir), { recursive: true });

    const pepper = randomBytes(32).toString("hex");
    secrets.add(pepper);
    await writeFile(join(root, "pepper.txt"), `${pepper}\n`, { mode: 0o600 });
    // wrangler dev reads .dev.vars from the config file's directory.
    await writeFile(join(root, ".dev.vars"), `TOKEN_PEPPER=${pepper}\n`, { mode: 0o600 });

    const config = join(root, "wrangler.jsonc");
    await writeFile(
      config,
      JSON.stringify(
        {
          name: "minpm-e2e",
          main: join(REPO, "apps/worker/src/index.ts"),
          compatibility_date: await compatibilityDate(),
          vars: { REGISTRY_URL: "" },
          // Same as the deploy contract. Without it, auth endpoints (/-/auth/token, OIDC exchange) fail closed with 503 (ADR-06 §6).
          ratelimits: [{ name: "AUTH_RATE_LIMIT", namespace_id: "1001", simple: { limit: 100, period: 60 } }],
          r2_buckets: [{ binding: "BLOBS", bucket_name: "minpm-blobs" }],
          d1_databases: [
            {
              binding: "DB",
              database_name: "minpm-metadata",
              migrations_dir: join(REPO, "packages/metadata-d1/migrations"),
            },
          ],
          secrets: { required: ["TOKEN_PEPPER"] },
        },
        null,
        2,
      ),
    );

    const env = cleanEnv(root);
    const migrate = await run(
      process.execPath,
      [WRANGLER_BIN, "d1", "migrations", "apply", "DB", "--local", "--config", config],
      {
        cwd: E2E_DIR,
        env,
        timeoutMs: 120_000,
      },
    );
    if (migrate.code !== 0)
      throw new RunError(
        `migration failed (exit ${migrate.code})\n${mask(migrate.stdout + migrate.stderr).slice(-3000)}`,
      );

    const port = await freePort();
    let inspectorPort = await freePort();
    while (inspectorPort === port) inspectorPort = await freePort();
    const origin = `http://127.0.0.1:${port}`;
    const url = `${origin}/`;

    // Spawn in a process group so the workerd child is stopped with it.
    child = spawn(
      process.execPath,
      [
        WRANGLER_BIN,
        "dev",
        "--config",
        config,
        "--port",
        String(port),
        "--ip",
        "127.0.0.1",
        "--inspector-port",
        String(inspectorPort),
      ],
      { cwd: E2E_DIR, env, stdio: ["ignore", "pipe", "pipe"], detached: true },
    );
    const keep = (chunk: Buffer) => {
      logs.push(chunk.toString("utf8"));
      if (logs.length > 400) logs.splice(0, logs.length - 400);
    };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    child.on("exit", () => {
      exited = true;
    });
    const logTail = () => mask(logs.join("")).slice(-4000);
    await waitForReady(url, child, () => exited, logTail);

    const started = child;

    const cli = async (args: string[]): Promise<RunResult> =>
      run(process.execPath, [TSX_BIN, CLI_ENTRY, ...args], {
        // The CLI walks up from cwd looking for node_modules/.bin/wrangler.
        cwd: E2E_DIR,
        env,
        timeoutMs: 120_000,
      });
    const target = ["--local", "--config", config];

    let rcCounter = 0;
    return {
      root,
      port,
      url,
      origin,
      mask,
      logTail,
      async mkdir(name) {
        const dir = await mkdtemp(join(root, "projects", `${name}-`));
        return dir;
      },
      async createToken({ label, permission, scopes }) {
        const args = ["token", "create", "--label", label, "--permission", permission];
        if (scopes) args.push("--scope", ...scopes);
        args.push(...target, "--pepper-file", join(root, "pepper.txt"));
        const result = await cli(args);
        const token = result.stdout.trim();
        if (token) secrets.add(token);
        const id = /Created token (\S+)/.exec(result.stderr)?.[1];
        if (result.code !== 0 || !id || !token || token.includes("\n")) {
          throw new RunError(`minpm token create failed (exit ${result.code})\n${mask(result.stderr).slice(-2000)}`);
        }
        return { id, token, label };
      },
      async revokeToken(id) {
        const result = await cli(["token", "revoke", id, ...target]);
        if (result.code !== 0) throw new RunError(`minpm token revoke failed\n${mask(result.stderr)}`);
      },
      async npm(args, { cwd, token, cache, env: extraEnv }) {
        const cacheDir = cache ?? join(root, "npm-cache");
        rcCounter += 1;
        const userconfig = join(root, "npm-rc", `user-${rcCounter}.npmrc`);
        const lines = [`registry=${url}`, "audit=false", "fund=false", "update-notifier=false"];
        if (token !== null) lines.push(`//127.0.0.1:${port}/:_authToken=${token}`);
        await writeFile(userconfig, `${lines.join("\n")}\n`, { mode: 0o600 });
        const globalconfig = join(root, "npm-rc", "global.npmrc");
        await writeFile(globalconfig, "");
        const result = await run(
          "npm",
          ["--userconfig", userconfig, "--globalconfig", globalconfig, "--cache", cacheDir, "--registry", url, ...args],
          {
            cwd,
            env: cleanEnv(root, {
              npm_config_userconfig: userconfig,
              npm_config_globalconfig: globalconfig,
              npm_config_cache: cacheDir,
              npm_config_registry: url,
              ...extraEnv,
            }),
            timeoutMs: 180_000,
          },
        );
        return { code: result.code, stdout: mask(result.stdout), stderr: mask(result.stderr) };
      },
      async stop() {
        try {
          if (started.pid !== undefined && !exited) {
            try {
              process.kill(-started.pid, "SIGTERM");
            } catch {
              // Already exited.
            }
            const deadline = Date.now() + 15_000;
            while (!exited && Date.now() < deadline) await sleep(100);
            if (!exited) {
              try {
                process.kill(-started.pid, "SIGKILL");
              } catch {
                // Already exited.
              }
            }
          }
          const deadline = Date.now() + 10_000;
          while ((await portIsOpen(port)) && Date.now() < deadline) await sleep(100);
          if (await portIsOpen(port)) throw new RunError(`port ${port} is still open after wrangler dev stopped`);
        } finally {
          await cleanup();
        }
      },
    };
  } catch (error) {
    if (child?.pid !== undefined && !exited) {
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // Already exited.
      }
    }
    await cleanup();
    throw error;
  }
}

export function sha512Integrity(bytes: Uint8Array): string {
  return `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
}

/** Writes package.json and files into a temp project directory. */
export async function writeProject(
  dir: string,
  manifest: Record<string, unknown>,
  files: Record<string, string> = {},
): Promise<void> {
  await writeFile(join(dir, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  for (const [name, content] of Object.entries(files)) await writeFile(join(dir, name), content);
}

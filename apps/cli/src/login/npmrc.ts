import { randomBytes } from "node:crypto";
import { chmod, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

/**
 * Writes the registry token to `~/.npmrc` (ADR-06 §3). npm, pnpm, and Bun read the same key.
 * The token plaintext is written only to the file, never to output or logs.
 */

/** Key npm looks up for a registry token. `https://npm.example.com/npm/` → `//npm.example.com/npm/:_authToken` */
export function authTokenKey(registry: URL): string {
  return `//${registry.host}${registry.pathname}:_authToken`;
}

/**
 * Inserts or replaces `key=value` lines. Every existing line with the same key is removed and one line is appended. Other lines stay as they are.
 * Key comparison ignores surrounding whitespace (same as npm's ini parser).
 */
export function upsertNpmrc(content: string, entries: readonly (readonly [key: string, value: string])[]): string {
  const keys = new Set(entries.map(([key]) => key));
  const kept = content.split(/\r?\n/).filter((line) => {
    const eq = line.indexOf("=");
    return eq === -1 || !keys.has(line.slice(0, eq).trim());
  });
  while (kept.length > 0 && kept.at(-1) === "") {
    kept.pop();
  }
  return `${[...kept, ...entries.map(([key, value]) => `${key}=${value}`)].join("\n")}\n`;
}

/** Resolves the user config file path in the same order as npm. */
export function userNpmrcPath(env: Record<string, string | undefined>, home: string = homedir()): string {
  return env.NPM_CONFIG_USERCONFIG || env.npm_config_userconfig || join(home, ".npmrc");
}

/** null if the file does not exist. */
export async function readTextIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * Writes a temp file (0600) in the same directory, then replaces the target with rename. A failure midway leaves the existing file unchanged.
 * If the path is a symlink, the real file is updated and the link is kept.
 */
export async function writeSecretFile(path: string, content: string): Promise<void> {
  let target = path;
  try {
    target = await realpath(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const temp = join(dirname(target), `.${basename(target)}.minpm-${randomBytes(6).toString("hex")}.tmp`);
  try {
    await writeFile(temp, content, { mode: 0o600, flag: "wx" });
    // Force 0600 regardless of umask.
    await chmod(temp, 0o600);
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

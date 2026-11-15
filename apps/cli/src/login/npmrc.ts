import { randomBytes } from "node:crypto";
import { chmod, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

/**
 * `~/.npmrc`에 레지스트리 토큰을 쓴다 (ADR-06 §3). npm·pnpm·Bun이 같은 키를 읽는다.
 * 토큰 원문은 파일에만 쓰고 출력·로그에 남기지 않는다.
 */

/** npm이 레지스트리 토큰을 찾는 키. `https://npm.example.com/npm/` → `//npm.example.com/npm/:_authToken` */
export function authTokenKey(registry: URL): string {
  return `//${registry.host}${registry.pathname}:_authToken`;
}

/**
 * `key=value` 줄을 넣거나 바꾼다. 같은 키의 기존 줄은 모두 지우고 끝에 한 줄을 더한다. 나머지 줄은 그대로 둔다.
 * 키 비교는 앞뒤 공백을 무시한다(npm의 ini 파서와 같다).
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

/** npm과 같은 순서로 사용자 설정 파일 위치를 정한다. */
export function userNpmrcPath(env: Record<string, string | undefined>, home: string = homedir()): string {
  return env.NPM_CONFIG_USERCONFIG || env.npm_config_userconfig || join(home, ".npmrc");
}

/** 파일이 없으면 null. */
export async function readTextIfExists(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

/**
 * 같은 디렉터리의 임시 파일(0600)에 쓰고 rename으로 바꾼다. 중간에 실패해도 기존 파일은 그대로다.
 * 경로가 symlink면 실제 파일을 바꿔 링크를 유지한다.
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
    // umask와 무관하게 0600으로 둔다.
    await chmod(temp, 0o600);
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

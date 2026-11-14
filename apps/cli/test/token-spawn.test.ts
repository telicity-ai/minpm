import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createToken, type TokenCommandDeps } from "../src/commands/token.ts";
import { runWranglerProcess, WranglerNotStartedError } from "../src/token/wrangler.ts";

// 가짜가 아닌 실제 spawn 경로를 탄다. shebang 스크립트는 Windows에서 돌지 않는다.
describe.skipIf(process.platform === "win32")("runWranglerProcess (실제 spawn)", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "minpm-wrangler-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  async function installFake(script: string): Promise<void> {
    const bin = join(dir, "node_modules", ".bin");
    await mkdir(bin, { recursive: true });
    const file = join(bin, "wrangler");
    await writeFile(file, `#!/usr/bin/env node\n${script}\n`);
    await chmod(file, 0o755);
  }

  // 환경 전체를 덤프하지 않고 필요한 사실만 보고한다. needle(pepper·토큰 원문)은 스크립트 소스에 박아 환경 변수로 노출하지 않는다.
  const factsScript = (needles: string[], dumpTo?: string) => `
const needles = ${JSON.stringify(needles)};
const env = process.env;
const args = process.argv.slice(2);
const facts = {
  args,
  hasPepper: "TOKEN_PEPPER" in env,
  marker: env.MINPM_TEST_MARKER ?? null,
  hasPath: typeof env.PATH === "string",
  envLeaks: Object.values(env).some((v) => needles.some((n) => String(v).includes(n))),
  argsLeak: args.some((a) => needles.some((n) => a.includes(n))),
};
${dumpTo ? `require("node:fs").writeFileSync(${JSON.stringify(dumpTo)}, JSON.stringify(facts));` : "process.stdout.write(JSON.stringify(facts));"}
process.stderr.write("err-out");
process.exit(Number(env.MINPM_TEST_EXIT ?? 0));`;

  // 호스트 환경을 통째로 넘기지 않는다. node를 찾는 데 필요한 PATH와 테스트 변수만 준다.
  const childEnv = (extra: Record<string, string> = {}) => ({ PATH: process.env.PATH ?? "", ...extra });

  it("자식 환경에서 TOKEN_PEPPER만 빠지고 나머지는 전달된다", async () => {
    await installFake(factsScript(["super-secret-pepper"]));
    const result = await runWranglerProcess(["x"], {
      cwd: dir,
      env: childEnv({ TOKEN_PEPPER: "super-secret-pepper", MINPM_TEST_MARKER: "marker-1" }),
    });
    const seen = JSON.parse(result.stdout);
    expect(seen.hasPepper).toBe(false);
    expect(seen.envLeaks).toBe(false);
    expect(seen.marker).toBe("marker-1");
    expect(seen.hasPath).toBe(true);
  });

  it("인자 배열이 shell 해석 없이 그대로 한 인자씩 전달된다", async () => {
    await installFake(factsScript([]));
    const args = [
      "d1",
      "execute",
      "DB",
      "--command",
      `INSERT 'a b'; $(touch ${join(dir, "pwned")}) "q" \`x\` && echo hi`,
      "",
    ];
    const result = await runWranglerProcess(args, { cwd: dir, env: childEnv() });
    expect(JSON.parse(result.stdout).args).toEqual(args);
    await expect(readFile(join(dir, "pwned"))).rejects.toThrow();
  });

  it("종료 코드, stdout, stderr를 그대로 돌려준다", async () => {
    await installFake(factsScript([]));
    const ok = await runWranglerProcess([], { cwd: dir, env: childEnv({ MINPM_TEST_EXIT: "0" }) });
    expect(ok).toMatchObject({ exitCode: 0, stderr: "err-out" });
    const failed = await runWranglerProcess([], { cwd: dir, env: childEnv({ MINPM_TEST_EXIT: "3" }) });
    expect(failed.exitCode).toBe(3);
    expect(JSON.parse(failed.stdout).args).toEqual([]);
    expect(failed.stderr).toBe("err-out");
  });

  it("wrangler가 없으면 WranglerNotStartedError다", async () => {
    await expect(runWranglerProcess([], { cwd: dir, env: { PATH: dir } })).rejects.toBeInstanceOf(
      WranglerNotStartedError,
    );
  });

  it("createToken을 기본 실행기로 끝까지 돌려도 자식은 pepper와 원문을 보지 못한다", async () => {
    const record = join(dir, "record.json");
    const pepper = "e2e-pepper-value";
    const token = "minpm_abcdefghijklmnop_E2ESecretE2ESecretE2ESecretE2ESecretE2ESec";
    await installFake(
      `${factsScript([pepper, "E2ESecret", token], record)}`.replace(
        "process.stderr.write",
        `process.stdout.write('[{"results":[],"success":true,"meta":{}}]');process.stderr.write`,
      ),
    );
    const out: string[] = [];
    const err: string[] = [];
    const env = childEnv({ TOKEN_PEPPER: pepper, MINPM_TEST_MARKER: "m" });
    const deps: TokenCommandDeps = {
      runWrangler: (args) => runWranglerProcess(args, { cwd: dir, env }),
      generateToken: async () => ({ token, publicId: "abcdefghijklmnop", tokenHash: "ab".repeat(32) }),
      resolveTokenExpiry: (_p, _d, now) => ({ ok: true, expiresAt: new Date(now.getTime() + 86_400_000) }),
      now: () => new Date("2026-01-01T00:00:00.000Z"),
      env,
      readFile: async () => "",
      stdout: (t) => out.push(t),
      stderr: (t) => err.push(t),
    };
    expect(await createToken({ label: "ci" }, deps)).toBe(0);
    const seen = JSON.parse(await readFile(record, "utf8"));
    expect(seen.hasPepper).toBe(false);
    expect(seen.envLeaks).toBe(false);
    expect(seen.argsLeak).toBe(false);
    expect(seen.marker).toBe("m");
    expect(out.join("") === `${token}\n`).toBe(true);
  });
});

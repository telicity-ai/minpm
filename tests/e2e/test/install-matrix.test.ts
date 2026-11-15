import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type IssuedToken,
  type Registry,
  type RunResult,
  sha512Integrity,
  startRegistry,
  writeProject,
} from "./support/harness.ts";

/**
 * v0.1 클라이언트 호환성 매트릭스 (§10.1, NFR-05).
 *
 * `wrangler dev`로 띄운 레지스트리(로컬 D1·R2)에 대해, fixture 프로젝트를 테스트 시점에 임시 디렉터리에 만들고
 * 실제 클라이언트(`npm publish`·`npm install`)를 실행한다. 저장소에 중첩 프로젝트를 커밋하지 않는다
 * (상위 디렉터리의 package.json·packageManager·workspaces 설정이 각 클라이언트의 동작에 섞여 들지 않게 한다).
 * 토큰은 실제 CLI(`minpm token create`)로 발급한다. 하네스는 `support/harness.ts`.
 *
 * 환경변수 `MINPM_E2E=0`이면 이 파일의 실제 npm 테스트를 건너뛴다(wrangler dev·npm을 쓸 수 없는 환경용).
 *
 * M1 범위는 npm이다. pnpm·yarn-modern·bun은 M2, namespace routing은 P1이라 `it.todo`로 남긴다.
 */
const ENABLED = process.env.MINPM_E2E !== "0";
const CLIENTS = ["npm", "pnpm", "yarn-modern", "bun"] as const;

const INSTALL_SCENARIOS = [
  "scoped private package install",
  "transitive deps install",
  "private token usage",
  "dist-tag / integrity",
  "existing lockfile resolution",
] as const;

const unique = () => randomBytes(5).toString("hex");

function fail(registry: Registry, label: string, result: RunResult): never {
  throw new Error(
    `${label} failed (exit ${result.code})\n--- stdout\n${result.stdout.slice(-1500)}\n--- stderr\n${result.stderr.slice(-2500)}\n--- wrangler dev\n${registry.logTail().slice(-1500)}`,
  );
}

function expectOk(registry: Registry, label: string, result: RunResult): RunResult {
  if (result.code !== 0) fail(registry, label, result);
  return result;
}

describe.skipIf(!ENABLED)("npm", () => {
  let registry: Registry;
  let scope: string;
  let publishToken: IssuedToken;
  let readToken: IssuedToken;

  beforeAll(async () => {
    registry = await startRegistry();
    scope = `@e2e${unique()}`;
    publishToken = await registry.createToken({ label: "e2e-publisher", permission: "publish", scopes: [scope] });
    readToken = await registry.createToken({ label: "e2e-reader", permission: "read" });
  });

  afterAll(async () => {
    await registry?.stop();
  });

  /** 패키지 디렉터리를 만든다. 내용은 index.js 한 파일이다. */
  async function makePackage(
    name: string,
    version: string,
    options: { dependencies?: Record<string, string>; body?: string } = {},
  ): Promise<{ dir: string; body: string }> {
    const dir = await registry.mkdir("pkg");
    const body = options.body ?? `module.exports = ${JSON.stringify(`${name}@${version}`)};\n`;
    await writeProject(
      dir,
      { name, version, main: "index.js", ...(options.dependencies ? { dependencies: options.dependencies } : {}) },
      { "index.js": body },
    );
    return { dir, body };
  }

  async function publish(dir: string, token: string | null, extra: string[] = []): Promise<RunResult> {
    return registry.npm(["publish", ...extra], { cwd: dir, token });
  }

  async function newProject(): Promise<string> {
    const dir = await registry.mkdir("app");
    await writeProject(dir, { name: "e2e-app", version: "1.0.0", private: true });
    return dir;
  }

  const install = (dir: string, args: string[], token: string | null = readToken.token, cache?: string) =>
    registry.npm(["install", "--no-audit", "--no-fund", ...args], { cwd: dir, token, ...(cache ? { cache } : {}) });

  /** `npm pack`으로 tarball을 만들어 독립적으로 integrity를 계산한다(레지스트리와 무관). */
  async function packIntegrity(dir: string): Promise<{ file: string; integrity: string; bytes: Buffer }> {
    const out = join(dir, "..", `pack-${unique()}`);
    await mkdir(out, { recursive: true });
    const result = expectOk(
      registry,
      "npm pack",
      await registry.npm(["pack", "--json", "--pack-destination", out], { cwd: dir, token: null }),
    );
    const [entry] = JSON.parse(result.stdout) as { filename: string; integrity: string }[];
    if (!entry) throw new Error("npm pack returned no entry");
    const file = join(out, entry.filename);
    const bytes = await readFile(file);
    const integrity = sha512Integrity(bytes);
    // npm이 보고한 값과도 대조한다(내 계산이 맞다는 확인).
    expect(entry.integrity).toBe(integrity);
    return { file, integrity, bytes };
  }

  it("native publish (required)", async () => {
    const name = `${scope}/pub-${unique()}`;
    const { dir } = await makePackage(name, "1.0.0");
    const published = expectOk(registry, "npm publish", await publish(dir, publishToken.token));
    expect(published.stdout).toContain(`+ ${name}@1.0.0`);

    const view = expectOk(
      registry,
      "npm view",
      await registry.npm(["view", name, "version"], { cwd: dir, token: readToken.token }),
    );
    expect(view.stdout.trim()).toBe("1.0.0");

    // 같은 버전 재게시는 실패한다(INV: 버전 불변). npm 11은 packument를 보고 클라이언트에서 먼저 거부하므로
    // PUT은 나가지 않는다. 문구: "You cannot publish over the previously published versions: 1.0.0."
    const again = await publish(dir, publishToken.token);
    expect(again.code).not.toBe(0);
    expect(again.stderr).toMatch(/cannot publish over the previously published versions: 1\.0\.0/);

    // 서버의 409는 npm 밖에서 같은 본문을 직접 PUT해 확인한다(클라이언트 사전 검사를 우회).
    const { bytes } = await packIntegrity(dir);
    const unscoped = name.slice(name.indexOf("/") + 1);
    const attachment = `${name}-1.0.0.tgz`;
    const body = {
      _id: name,
      name,
      "dist-tags": { latest: "1.0.0" },
      versions: {
        "1.0.0": {
          name,
          version: "1.0.0",
          dist: {
            integrity: sha512Integrity(bytes),
            shasum: createHash("sha1").update(bytes).digest("hex"),
            tarball: `${registry.url}${name}/-/${unscoped}-1.0.0.tgz`,
          },
        },
      },
      _attachments: {
        [attachment]: {
          content_type: "application/octet-stream",
          data: bytes.toString("base64"),
          length: bytes.length,
        },
      },
    };
    const response = await fetch(`${registry.url}${name.replace("/", "%2f")}`, {
      method: "PUT",
      headers: { authorization: `Bearer ${publishToken.token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(409);
  });

  it("trusted publishing: npm이 OIDC 교환 엔드포인트를 부르고, 거부되면 기존 토큰으로 게시한다 (ADR-07)", async () => {
    // npm CLI는 CI에서 `NPM_ID_TOKEN`이 있으면 이 JWT로 `/-/npm/v1/oidc/token/exchange/package/<escapedName>`을 부른다.
    // wrangler dev의 Worker는 실제 GitHub JWKS로 검증하므로 테스트 키로 서명한 JWT는 거부된다(성공 경로는 worker 테스트가 본다).
    // 여기서는 실제 npm이 그 경로를 부르는지, 401의 `message`를 읽는지, 실패해도 게시를 막지 않는지를 확인한다.
    const name = `${scope}/oidc-${unique()}`;
    const { dir } = await makePackage(name, "1.0.0");
    const segment = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    const fakeJwt = [
      segment({ alg: "RS256", typ: "JWT", kid: "not-a-github-key" }),
      segment({
        iss: "https://token.actions.githubusercontent.com",
        aud: "npm:127.0.0.1",
        repository_visibility: "private",
      }),
      Buffer.from("signature").toString("base64url"),
    ].join(".");

    const result = expectOk(
      registry,
      "npm publish (OIDC fallback)",
      await registry.npm(["publish", "--loglevel", "verbose"], {
        cwd: dir,
        token: publishToken.token,
        env: { GITHUB_ACTIONS: "true", NPM_ID_TOKEN: fakeJwt },
      }),
    );
    expect(result.stdout).toContain(`+ ${name}@1.0.0`);
    const log = `${result.stdout}\n${result.stderr}`;
    // npm verbose 로그: `http fetch POST 401 <url>`, `oidc Failed token exchange request with body message: <message>`
    expect(log).toContain(`POST 401 ${registry.url}-/npm/v1/oidc/token/exchange/package/${name.replace("/", "%2f")}`);
    expect(log).toContain("body message: OIDC token exchange error - unauthorized");
    expect(log).not.toContain(fakeJwt);
  });

  it("scoped private package install", async () => {
    const name = `${scope}/lib-${unique()}`;
    const { dir, body } = await makePackage(name, "1.2.3");
    expectOk(registry, "npm publish", await publish(dir, publishToken.token));

    const app = await newProject();
    expectOk(registry, "npm install", await install(app, [name]));
    const installed = join(app, "node_modules", ...name.split("/"));
    expect(await readFile(join(installed, "index.js"), "utf8")).toBe(body);
    expect(JSON.parse(await readFile(join(installed, "package.json"), "utf8"))).toMatchObject({
      name,
      version: "1.2.3",
    });
  });

  it("transitive deps install", async () => {
    const depName = `${scope}/dep-${unique()}`;
    const topName = `${scope}/top-${unique()}`;
    const dep = await makePackage(depName, "2.0.0");
    expectOk(registry, "publish dep", await publish(dep.dir, publishToken.token));
    const top = await makePackage(topName, "1.0.0", { dependencies: { [depName]: "^2.0.0" } });
    expectOk(registry, "publish top", await publish(top.dir, publishToken.token));

    const app = await newProject();
    expectOk(registry, "npm install", await install(app, [topName]));
    expect(await readFile(join(app, "node_modules", ...depName.split("/"), "index.js"), "utf8")).toBe(dep.body);
    const lock = JSON.parse(await readFile(join(app, "package-lock.json"), "utf8")) as {
      packages: Record<string, { resolved?: string }>;
    };
    expect(lock.packages[`node_modules/${depName}`]?.resolved).toMatch(new RegExp(`^${registry.origin}/`));
  });

  it("private token usage", async () => {
    const name = `${scope}/tok-${unique()}`;
    const { dir } = await makePackage(name, "1.0.0");
    const cwd = dir;

    // whoami는 토큰의 label을 돌려준다.
    const who = expectOk(registry, "npm whoami", await registry.npm(["whoami"], { cwd, token: publishToken.token }));
    expect(who.stdout.trim()).toBe(publishToken.label);

    // 토큰 없음: npm이 클라이언트에서 먼저 ENEEDAUTH로 거부한다(요청이 나가지 않는다).
    const noToken = await publish(dir, null);
    expect(noToken.code).not.toBe(0);
    expect(noToken.stderr).toContain("ENEEDAUTH");
    // 서버에 토큰 없이 읽기를 보내면 401이다(INV-4).
    const anonymousRead = await fetch(`${registry.url}${name.replace("/", "%2f")}`);
    expect(anonymousRead.status).toBe(401);
    expect(anonymousRead.headers.get("cache-control")).toBe("private, no-store");

    // 형식은 맞지만 발급된 적 없는 토큰: E401.
    const unknown = `minpm_${randomBytes(10)
      .toString("hex")
      .slice(0, 16)
      .replace(/[0189]/g, "a")}_${randomBytes(32).toString("base64url").slice(0, 43).padEnd(43, "x")}`;
    const bad = await publish(dir, unknown);
    expect(bad.code).not.toBe(0);
    expect(bad.stderr).toContain("E401");

    // read 토큰으로 publish: 권한 부족 E403.
    const readOnly = await publish(dir, readToken.token);
    expect(readOnly.code).not.toBe(0);
    expect(readOnly.stderr).toContain("E403");

    // publish 토큰이어도 scope 밖 이름은 E403.
    const other = await makePackage(`@other${unique()}/x`, "1.0.0");
    const outOfScope = await publish(other.dir, publishToken.token);
    expect(outOfScope.code).not.toBe(0);
    expect(outOfScope.stderr).toContain("E403");

    // 회수된 토큰은 즉시 E401. 새 토큰을 발급해 회수한다.
    const temporary = await registry.createToken({ label: "e2e-temp", permission: "publish", scopes: [scope] });
    expectOk(registry, "publish with temp token", await publish(dir, temporary.token));
    await registry.revokeToken(temporary.id);
    const next = await makePackage(`${scope}/tok2-${unique()}`, "1.0.0");
    const revoked = await publish(next.dir, temporary.token);
    expect(revoked.code).not.toBe(0);
    expect(revoked.stderr).toContain("E401");
    const revokedWhoami = await registry.npm(["whoami"], { cwd, token: temporary.token });
    expect(revokedWhoami.code).not.toBe(0);
    expect(revokedWhoami.stderr).toContain("E401");
  });

  it("dist-tag / integrity", async () => {
    // dist-tag를 바꾸는 명령(`npm dist-tag add/rm`)은 M2(501)라 여기서 다루지 않는다.
    // 여기서는 publish가 정하는 `latest`(와 `--tag`)와 integrity만 확인한다.
    const name = `${scope}/tag-${unique()}`;
    const v1 = await makePackage(name, "1.0.0");
    expectOk(registry, "publish 1.0.0", await publish(v1.dir, publishToken.token));
    const packed = await packIntegrity(v1.dir);

    const app = await newProject();
    expectOk(registry, "npm install", await install(app, [name]));
    const lock = JSON.parse(await readFile(join(app, "package-lock.json"), "utf8")) as {
      packages: Record<string, { version: string; resolved: string; integrity: string }>;
    };
    const entry = lock.packages[`node_modules/${name}`];
    const unscoped = name.slice(name.indexOf("/") + 1);
    expect(entry?.resolved).toBe(`${registry.origin}/${name}/-/${unscoped}-1.0.0.tgz`);
    expect(entry?.integrity).toBe(packed.integrity);

    // 레지스트리가 내려주는 tarball의 바이트도 같아야 한다.
    const download = await fetch(entry?.resolved ?? "", { headers: { authorization: `Bearer ${readToken.token}` } });
    expect(download.status).toBe(200);
    expect(sha512Integrity(Buffer.from(await download.arrayBuffer()))).toBe(packed.integrity);

    const tags = async () =>
      JSON.parse(
        expectOk(
          registry,
          "npm view dist-tags",
          await registry.npm(["view", name, "dist-tags", "--json"], { cwd: app, token: readToken.token }),
        ).stdout,
      ) as Record<string, string>;
    expect(await tags()).toEqual({ latest: "1.0.0" });

    // 두 번째 버전: latest가 옮겨 가고, 새 설치는 1.1.0을 받는다.
    const v2 = await makePackage(name, "1.1.0");
    expectOk(registry, "publish 1.1.0", await publish(v2.dir, publishToken.token));
    expect(await tags()).toEqual({ latest: "1.1.0" });
    const fresh = await newProject();
    expectOk(registry, "npm install latest", await install(fresh, [name]));
    expect(
      JSON.parse(await readFile(join(fresh, "node_modules", ...name.split("/"), "package.json"), "utf8")).version,
    ).toBe("1.1.0");

    // `--tag`로 게시한 버전은 그 태그에만 붙고 latest는 그대로다.
    const beta = await makePackage(name, "2.0.0-beta.1");
    expectOk(registry, "publish beta", await publish(beta.dir, publishToken.token, ["--tag", "beta"]));
    expect(await tags()).toEqual({ latest: "1.1.0", beta: "2.0.0-beta.1" });
  });

  it("existing lockfile resolution", async () => {
    const name = `${scope}/lock-${unique()}`;
    const pkg = await makePackage(name, "1.0.0");
    expectOk(registry, "npm publish", await publish(pkg.dir, publishToken.token));

    const app = await newProject();
    expectOk(registry, "npm install", await install(app, [name]));
    const lockBefore = await readFile(join(app, "package-lock.json"), "utf8");
    await rm(join(app, "node_modules"), { recursive: true, force: true });

    // 빈 캐시로 `npm ci`: lockfile의 resolved URL에서 tarball을 받아 integrity를 검증한다.
    const cache = join(registry.root, `ci-cache-${unique()}`);
    expectOk(
      registry,
      "npm ci",
      await registry.npm(["ci", "--no-audit", "--no-fund"], { cwd: app, token: readToken.token, cache }),
    );
    expect(await readFile(join(app, "node_modules", ...name.split("/"), "index.js"), "utf8")).toBe(pkg.body);
    expect(await readFile(join(app, "package-lock.json"), "utf8")).toBe(lockBefore);

    // 변조된 integrity는 거부한다.
    const lock = JSON.parse(lockBefore) as { packages: Record<string, { integrity: string }> };
    const locked = lock.packages[`node_modules/${name}`];
    if (!locked) throw new Error("lock entry missing");
    locked.integrity = `sha512-${Buffer.alloc(64, 1).toString("base64")}`;
    await writeFile(join(app, "package-lock.json"), JSON.stringify(lock));
    await rm(join(app, "node_modules"), { recursive: true, force: true });
    const tampered = await registry.npm(["ci", "--no-audit", "--no-fund"], {
      cwd: app,
      token: readToken.token,
      cache: join(registry.root, `ci-cache-${unique()}`),
    });
    expect(tampered.code).not.toBe(0);
    expect(tampered.stderr).toContain("EINTEGRITY");
  });
});

for (const client of CLIENTS) {
  if (client === "npm") continue;
  describe(client, () => {
    for (const scenario of INSTALL_SCENARIOS) {
      it.todo(scenario);
    }
    // v0.1 정식 publish 지원은 npm 기준이다. 나머지는 탐색 결과로 확정한다(M2).
    it.todo("native publish (exploratory)");
  });
}

describe("namespace routing", () => {
  it.todo("reserved private scope는 미발견이어도 npmjs.org로 나가지 않는다 (§7.1, §10.2)");
});

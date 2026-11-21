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
 * v0.1 client compatibility matrix (§10.1, NFR-05).
 *
 * Against a registry started with `wrangler dev` (local D1 and R2), fixture projects are created in temp
 * directories at test time and the real clients (`npm publish`, `npm install`) are run. Nested projects are not
 * committed in the repo (so a parent package.json, packageManager, or workspaces config cannot leak into a client).
 * Tokens are issued by the real CLI (`minpm token create`). The harness is `support/harness.ts`.
 *
 * `MINPM_E2E=0` skips this file's real npm tests (for environments that cannot run wrangler dev or npm).
 *
 * M1 covers npm. pnpm, yarn-modern, and bun are M2, and namespace routing is P1, so they stay as `it.todo`.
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

  /** Creates a package directory. Contents are a single index.js. */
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

  /** Builds a tarball with `npm pack` and computes integrity independently (not from the registry). */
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
    // Also compare with the value npm reported (a check that this calculation is right).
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

    // Republishing the same version fails (INV: version immutability). npm 11 sees the packument and rejects
    // on the client first, so no PUT is sent. Wording: "You cannot publish over the previously published versions: 1.0.0."
    const again = await publish(dir, publishToken.token);
    expect(again.code).not.toBe(0);
    expect(again.stderr).toMatch(/cannot publish over the previously published versions: 1\.0\.0/);

    // The server's 409 is checked by PUTting the same body outside npm (bypassing the client pre-check).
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

  it("trusted publishing: npm calls the OIDC exchange endpoint and, if rejected, publishes with the existing token (ADR-07)", async () => {
    // In CI, if `NPM_ID_TOKEN` is set, the npm CLI calls `/-/npm/v1/oidc/token/exchange/package/<escapedName>` with that JWT.
    // The wrangler dev Worker verifies against the real GitHub JWKS, so a JWT signed with a test key is rejected (the success path is in the worker tests).
    // Here we check that real npm calls that path, reads the 401 `message`, and still publishes after the failure.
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
    // npm verbose log: `http fetch POST 401 <url>`, `oidc Failed token exchange request with body message: <message>`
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

    // whoami returns the token's label.
    const who = expectOk(registry, "npm whoami", await registry.npm(["whoami"], { cwd, token: publishToken.token }));
    expect(who.stdout.trim()).toBe(publishToken.label);

    // No token: npm rejects on the client with ENEEDAUTH first (no request is sent).
    const noToken = await publish(dir, null);
    expect(noToken.code).not.toBe(0);
    expect(noToken.stderr).toContain("ENEEDAUTH");
    // A read sent to the server with no token is 401 (INV-4).
    const anonymousRead = await fetch(`${registry.url}${name.replace("/", "%2f")}`);
    expect(anonymousRead.status).toBe(401);
    expect(anonymousRead.headers.get("cache-control")).toBe("private, no-store");

    // Well-formed token that was never issued: E401.
    const unknown = `minpm_${randomBytes(10)
      .toString("hex")
      .slice(0, 16)
      .replace(/[0189]/g, "a")}_${randomBytes(32).toString("base64url").slice(0, 43).padEnd(43, "x")}`;
    const bad = await publish(dir, unknown);
    expect(bad.code).not.toBe(0);
    expect(bad.stderr).toContain("E401");

    // Publish with a read token: insufficient permission, E403.
    const readOnly = await publish(dir, readToken.token);
    expect(readOnly.code).not.toBe(0);
    expect(readOnly.stderr).toContain("E403");

    // A publish token still gets E403 for a name outside its scope.
    const other = await makePackage(`@other${unique()}/x`, "1.0.0");
    const outOfScope = await publish(other.dir, publishToken.token);
    expect(outOfScope.code).not.toBe(0);
    expect(outOfScope.stderr).toContain("E403");

    // A revoked token is E401 immediately. Issue a new token and revoke it.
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
    // Commands that change dist-tags (`npm dist-tag add/rm`) are M2 (501), so they are not covered here.
    // Here we only check `latest` (and `--tag`) as set by publish, plus integrity.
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

    // The tarball bytes the registry serves must match too.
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

    // Second version: latest moves, and a fresh install gets 1.1.0.
    const v2 = await makePackage(name, "1.1.0");
    expectOk(registry, "publish 1.1.0", await publish(v2.dir, publishToken.token));
    expect(await tags()).toEqual({ latest: "1.1.0" });
    const fresh = await newProject();
    expectOk(registry, "npm install latest", await install(fresh, [name]));
    expect(
      JSON.parse(await readFile(join(fresh, "node_modules", ...name.split("/"), "package.json"), "utf8")).version,
    ).toBe("1.1.0");

    // A version published with `--tag` is attached only to that tag; latest stays put.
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

    // `npm ci` with an empty cache: fetch the tarball from the lockfile's resolved URL and verify integrity.
    const cache = join(registry.root, `ci-cache-${unique()}`);
    expectOk(
      registry,
      "npm ci",
      await registry.npm(["ci", "--no-audit", "--no-fund"], { cwd: app, token: readToken.token, cache }),
    );
    expect(await readFile(join(app, "node_modules", ...name.split("/"), "index.js"), "utf8")).toBe(pkg.body);
    expect(await readFile(join(app, "package-lock.json"), "utf8")).toBe(lockBefore);

    // A tampered integrity is rejected.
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
    // Official v0.1 publish support is npm. The rest are settled from exploratory results (M2).
    it.todo("native publish (exploratory)");
  });
}

describe("namespace routing", () => {
  it.todo("a reserved private scope does not fall through to npmjs.org even when not found (§7.1, §10.2)");
});

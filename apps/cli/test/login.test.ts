import { mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLoginRequest } from "@minpm/registry-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type LoginDeps, login } from "../src/commands/login.ts";
import { startLoopback } from "../src/login/loopback.ts";
import { authTokenKey, upsertNpmrc, userNpmrcPath, writeSecretFile } from "../src/login/npmrc.ts";

const TOKEN = `minpm_${"a".repeat(16)}_${"B".repeat(43)}`;
const REGISTRY = "https://npm.example.com/npm/";

interface Scenario {
  callback?: (authorize: URL) => Record<string, string>;
  response?: { status: number; body: unknown };
  npmrc?: string | null;
  browser?: boolean;
  fetchThrows?: boolean;
}

function harness(scenario: Scenario = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const files = new Map<string, string>();
  if (scenario.npmrc != null) files.set("/home/dev/.npmrc", scenario.npmrc);
  const requests: { url: string; body: Record<string, string> }[] = [];
  let opened: URL | undefined;
  let closed = false;

  const deps: LoginDeps = {
    createLoginRequest,
    startLoopback: async (state) => ({
      redirectUri: "http://127.0.0.1:53682/",
      waitForCallback: async () => {
        const authorize = opened ?? new URL(err.join("").match(/https:\/\/\S+/)?.[0] ?? "https://invalid/");
        const query = scenario.callback?.(authorize) ?? { code: "C".repeat(43), state };
        return new URLSearchParams(query);
      },
      close: () => {
        closed = true;
      },
    }),
    openBrowser: async (url) => {
      opened = new URL(url);
      return true;
    },
    fetch: async (input, init) => {
      if (scenario.fetchThrows) throw new TypeError("network down");
      requests.push({ url: String(input), body: JSON.parse(String(init?.body)) });
      const response = scenario.response ?? {
        status: 200,
        body: { token: TOKEN, username: "dev@example.com", permission: "read", expires: "2026-04-01T00:00:00.000Z" },
      };
      return new Response(JSON.stringify(response.body), { status: response.status });
    },
    readText: async (path) => files.get(path) ?? null,
    writeSecretFile: async (path, content) => {
      files.set(path, content);
    },
    env: { HOME: "/home/dev", NPM_CONFIG_USERCONFIG: "/home/dev/.npmrc" },
    hostname: () => "dev-laptop",
    stdout: (text) => out.push(text),
    stderr: (text) => err.push(text),
  };
  return {
    deps,
    files,
    requests,
    out,
    err,
    get opened() {
      return opened;
    },
    get closed() {
      return closed;
    },
    run: (options: Partial<Parameters<typeof login>[0]> = {}) =>
      login({ registry: REGISTRY, browser: scenario.browser ?? true, ...options }, deps),
  };
}

describe("minpm login", () => {
  it("opens the approval URL, exchanges the code, and writes the token to .npmrc", async () => {
    const h = harness({ npmrc: "save-exact=true\n//npm.example.com/npm/:_authToken=old\n" });
    expect(await h.run({ scope: "@acme" })).toBe(0);

    const authorize = h.opened as URL;
    expect(authorize.origin + authorize.pathname).toBe("https://npm.example.com/npm/-/web/authorize");
    expect(authorize.searchParams.get("redirect_uri")).toBe("http://127.0.0.1:53682/");
    expect(authorize.searchParams.get("code_challenge_method")).toBe("S256");
    expect(authorize.searchParams.get("client")).toBe("dev-laptop");

    expect(h.requests).toHaveLength(1);
    const [request] = h.requests;
    expect(request?.url).toBe("https://npm.example.com/npm/-/auth/token");
    expect(request?.body).toMatchObject({
      grant_type: "authorization_code",
      code: "C".repeat(43),
      redirect_uri: "http://127.0.0.1:53682/",
    });
    expect(request?.body.code_verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // The verifier is sent only on the exchange request; the browser URL carries only the challenge.
    expect(authorize.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(authorize.href).not.toContain(request?.body.code_verifier);

    expect(h.files.get("/home/dev/.npmrc")).toBe(
      `save-exact=true\n//npm.example.com/npm/:_authToken=${TOKEN}\n@acme:registry=${REGISTRY}\n`,
    );
    expect(h.closed).toBe(true);
  });

  it("token plaintext does not appear on stdout or stderr", async () => {
    const h = harness();
    expect(await h.run()).toBe(0);
    const printed = [...h.out, ...h.err].join("");
    expect(printed).not.toContain(TOKEN);
    expect(printed).toContain("dev@example.com");
    expect(printed).toContain("--scope");
  });

  it("with --no-browser, prints the address and does not open a browser", async () => {
    const h = harness({ browser: false });
    expect(await h.run()).toBe(0);
    expect(h.opened).toBeUndefined();
    expect(h.err.join("")).toContain("https://npm.example.com/npm/-/web/authorize?");
  });

  it("a denial in the browser fails without exchanging", async () => {
    const h = harness({ callback: (a) => ({ error: "access_denied", state: a.searchParams.get("state") ?? "" }) });
    expect(await h.run()).toBe(1);
    expect(h.requests).toHaveLength(0);
    expect(h.files.size).toBe(0);
    expect(h.err.join("")).toContain("denied");
  });

  it("a registry refusal leaves .npmrc unchanged", async () => {
    const h = harness({ npmrc: "x=1\n", response: { status: 400, body: { error: "invalid_grant" } } });
    expect(await h.run()).toBe(1);
    expect(h.files.get("/home/dev/.npmrc")).toBe("x=1\n");
    expect(h.err.join("")).toContain("invalid_grant");
    expect(h.closed).toBe(true);
  });

  it("does not write when the response token has the wrong shape", async () => {
    const h = harness({
      response: { status: 200, body: { token: "nope", username: "u", permission: "read", expires: "x" } },
    });
    expect(await h.run()).toBe(1);
    expect(h.files.size).toBe(0);
  });

  it("fails when the registry is unreachable", async () => {
    const h = harness({ fetchThrows: true });
    expect(await h.run()).toBe(1);
    expect(h.err.join("")).toContain("Cannot reach");
  });

  it.each([
    ["http remote", "http://npm.example.com/"],
    ["not a URL", "npm.example.com"],
    ["includes credentials", "https://user:pass@npm.example.com/"],
    ["includes a query", "https://npm.example.com/?x=1"],
  ])("--registry: rejects %s", async (_name, registry) => {
    const h = harness();
    expect(await h.run({ registry })).toBe(1);
    expect(h.requests).toHaveLength(0);
  });

  it("allows http only for localhost and appends a trailing /", async () => {
    const h = harness();
    expect(await h.run({ registry: "http://127.0.0.1:8787" })).toBe(0);
    expect(h.requests[0]?.url).toBe("http://127.0.0.1:8787/-/auth/token");
  });

  it("rejects a malformed --scope", async () => {
    const h = harness();
    expect(await h.run({ scope: "acme" })).toBe(1);
  });
});

describe(".npmrc", () => {
  it("authTokenKey uses the host (including the port) and the path", () => {
    expect(authTokenKey(new URL("https://npm.example.com/"))).toBe("//npm.example.com/:_authToken");
    expect(authTokenKey(new URL("http://127.0.0.1:8787/npm/"))).toBe("//127.0.0.1:8787/npm/:_authToken");
  });

  it("upsertNpmrc replaces only the matching key and leaves the rest", () => {
    const before = "a=1\n # comment\n//h/:_authToken = old\r\nb=2\n//h/:_authToken=older\n\n";
    expect(upsertNpmrc(before, [["//h/:_authToken", "new"]])).toBe("a=1\n # comment\nb=2\n//h/:_authToken=new\n");
    expect(upsertNpmrc("", [["k", "v"]])).toBe("k=v\n");
  });

  it("userNpmrcPath resolves in the same order as npm", () => {
    expect(userNpmrcPath({ NPM_CONFIG_USERCONFIG: "/x" }, "/home")).toBe("/x");
    expect(userNpmrcPath({ npm_config_userconfig: "/y" }, "/home")).toBe("/y");
    expect(userNpmrcPath({}, "/home")).toBe("/home/.npmrc");
  });

  describe("writeSecretFile", () => {
    let dir: string;
    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), "minpm-login-"));
    });
    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    it.skipIf(process.platform === "win32")(
      "writes 0600 and resets to 0600 regardless of the previous mode",
      async () => {
        const path = join(dir, ".npmrc");
        await writeFile(path, "old\n", { mode: 0o644 });
        await writeSecretFile(path, "new\n");
        expect(await readFile(path, "utf8")).toBe("new\n");
        expect((await stat(path)).mode & 0o777).toBe(0o600);
      },
    );

    it.skipIf(process.platform === "win32")("a symlink keeps the link and updates the real file", async () => {
      const real = join(dir, "dotfiles-npmrc");
      const link = join(dir, ".npmrc");
      await writeFile(real, "old\n");
      await symlink(real, link);
      await writeSecretFile(link, "new\n");
      expect(await readFile(real, "utf8")).toBe("new\n");
      expect(await readFile(link, "utf8")).toBe("new\n");
    });
  });
});

describe("loopback server", () => {
  it("binds only to 127.0.0.1 and accepts only a callback whose state matches", async () => {
    const server = await startLoopback("expected-state-value");
    try {
      expect(server.redirectUri).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
      const waiting = server.waitForCallback(5000);

      expect((await fetch(`${server.redirectUri}?code=x&state=wrong`)).status).toBe(400);
      expect((await fetch(`${server.redirectUri}favicon.ico`)).status).toBe(404);
      const ok = await fetch(`${server.redirectUri}?code=abc&state=expected-state-value`);
      expect(ok.status).toBe(200);
      expect(ok.headers.get("cache-control")).toBe("no-store");

      const params = await waiting;
      expect(params.get("code")).toBe("abc");
    } finally {
      server.close();
    }
  });

  it("throws if it does not arrive in time", async () => {
    const server = await startLoopback("expected-state-value");
    try {
      await expect(server.waitForCallback(10)).rejects.toThrow("timed out");
    } finally {
      server.close();
    }
  });
});

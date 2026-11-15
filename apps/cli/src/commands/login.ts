import { spawn } from "node:child_process";
import { hostname } from "node:os";
import { createLoginRequest, parseToken } from "@minpm/registry-core";
import type { Command } from "commander";
import { type LoopbackServer, startLoopback } from "../login/loopback.ts";
import { authTokenKey, readTextIfExists, upsertNpmrc, userNpmrcPath, writeSecretFile } from "../login/npmrc.ts";
import { sanitizeText } from "../token/format.ts";
import { CliError } from "../token/wrangler.ts";

/** 승인을 기다리는 시간. Access 로그인(IdP)까지 거치므로 넉넉히 둔다. */
const CALLBACK_TIMEOUT_MS = 5 * 60 * 1000;
const SCOPE = /^@[a-z0-9][a-z0-9._-]*$/;
const CLIENT = /^[A-Za-z0-9._ -]{1,64}$/;

/** 명령이 바깥 세계에 닿는 지점. 테스트는 가짜를 주입한다. */
export interface LoginDeps {
  createLoginRequest: typeof createLoginRequest;
  startLoopback(expectedState: string): Promise<LoopbackServer>;
  /** 브라우저를 열지 못하면 false. 사용자는 출력된 주소를 직접 연다. */
  openBrowser(url: string): Promise<boolean>;
  fetch: typeof fetch;
  readText(path: string): Promise<string | null>;
  writeSecretFile(path: string, content: string): Promise<void>;
  env: Record<string, string | undefined>;
  hostname(): string;
  stdout(text: string): void;
  stderr(text: string): void;
}

const defaultDeps: LoginDeps = {
  createLoginRequest,
  startLoopback,
  openBrowser,
  fetch: (input, init) => fetch(input, init),
  readText: readTextIfExists,
  writeSecretFile,
  env: process.env,
  hostname,
  stdout: (text) => {
    process.stdout.write(text);
  },
  stderr: (text) => {
    process.stderr.write(text);
  },
};

export interface LoginOptions {
  registry: string;
  scope?: string;
  npmrc?: string;
  /** commander의 `--no-browser` */
  browser?: boolean;
}

/**
 * `minpm login` — 브라우저에서 Cloudflare Access로 로그인하고 승인하면 read 토큰을 받아 `~/.npmrc`에 쓴다 (ADR-06 §3).
 * loopback redirect + PKCE(RFC 8252, RFC 7636)라 토큰 원문은 브라우저·클립보드·터미널에 나오지 않는다.
 */
export async function login(options: LoginOptions, deps: LoginDeps): Promise<number> {
  let server: LoopbackServer | undefined;
  try {
    const registry = parseRegistry(options.registry);
    const scope = parseScope(options.scope);
    const request = await deps.createLoginRequest();
    server = await deps.startLoopback(request.state);

    const authorize = new URL("-/web/authorize", registry);
    authorize.searchParams.set("redirect_uri", server.redirectUri);
    authorize.searchParams.set("code_challenge", request.codeChallenge);
    authorize.searchParams.set("code_challenge_method", "S256");
    authorize.searchParams.set("state", request.state);
    const client = deps.hostname();
    if (CLIENT.test(client)) authorize.searchParams.set("client", client);

    const opened = options.browser !== false && (await deps.openBrowser(authorize.href));
    deps.stderr(
      `${opened ? "Opened your browser to approve this login." : "Open this address in your browser to approve this login:"}\n  ${authorize.href}\n`,
    );

    let callback: URLSearchParams;
    try {
      callback = await server.waitForCallback(CALLBACK_TIMEOUT_MS);
    } catch {
      throw new CliError("Timed out waiting for the browser. Run `minpm login` again.");
    }
    if (callback.get("error") === "access_denied") throw new CliError("The login was denied in the browser.");
    const code = callback.get("code");
    if (code === null) throw new CliError("The browser did not return a login code.");

    const issued = await exchange(deps, registry, {
      grant_type: "authorization_code",
      code,
      code_verifier: request.codeVerifier,
      redirect_uri: server.redirectUri,
    });

    const path = options.npmrc ?? userNpmrcPath(deps.env);
    const entries: [string, string][] = [[authTokenKey(registry), issued.token]];
    if (scope !== undefined) entries.push([`${scope}:registry`, registry.href]);
    await deps.writeSecretFile(path, upsertNpmrc((await deps.readText(path)) ?? "", entries));

    deps.stderr(
      [
        `Logged in to ${registry.href} as ${sanitizeText(issued.username)}`,
        `  permission: ${sanitizeText(issued.permission)}`,
        `  expires:    ${sanitizeText(issued.expires)}`,
        `Saved the token to ${path}${scope === undefined ? "" : ` and routed ${scope} packages to this registry`}.`,
        ...(scope === undefined
          ? [`Add \`@<scope>:registry=${registry.href}\` to .npmrc, or run again with --scope, to install from it.`]
          : []),
        "",
      ].join("\n"),
    );
    return 0;
  } catch (error) {
    deps.stderr(`minpm login: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  } finally {
    server?.close();
  }
}

interface Issued {
  token: string;
  username: string;
  permission: string;
  expires: string;
}

async function exchange(deps: LoginDeps, registry: URL, body: Record<string, string>): Promise<Issued> {
  let res: Response;
  try {
    res = await deps.fetch(new URL("-/auth/token", registry), {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
    });
  } catch {
    throw new CliError(`Cannot reach ${registry.href}.`);
  }
  let parsed: unknown;
  try {
    parsed = await res.json();
  } catch {
    parsed = null;
  }
  const fields = typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  if (!res.ok) {
    const reason = typeof fields.error === "string" ? sanitizeText(fields.error) : `HTTP ${res.status}`;
    throw new CliError(`The registry refused the login (${reason}). Run \`minpm login\` again.`);
  }
  const { token, username, permission, expires } = fields;
  if (
    typeof token !== "string" ||
    parseToken(token) === null ||
    typeof username !== "string" ||
    typeof permission !== "string" ||
    typeof expires !== "string"
  ) {
    throw new CliError("The registry returned an unexpected response.");
  }
  return { token, username, permission, expires };
}

function parseRegistry(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new CliError("--registry must be a URL, e.g. https://npm.example.com/");
  }
  const local = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw new CliError("--registry must use https (http is allowed only for localhost).");
  }
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "") {
    throw new CliError("--registry must not contain credentials, a query or a fragment.");
  }
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url;
}

function parseScope(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (!SCOPE.test(value)) throw new CliError("--scope must look like @acme.");
  return value;
}

/** 셸 없이 기본 브라우저를 연다. 실패해도 로그인은 계속한다(사용자가 주소를 직접 연다). */
function openBrowser(url: string): Promise<boolean> {
  const [command, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
        ? ["rundll32", ["url.dll,FileProtocolHandler", url]]
        : ["xdg-open", [url]];
  return new Promise((resolve) => {
    try {
      const child = spawn(command, args, { stdio: "ignore", detached: true });
      child.once("error", () => resolve(false));
      child.once("spawn", () => {
        child.unref();
        resolve(true);
      });
    } catch {
      resolve(false);
    }
  });
}

export function registerLogin(program: Command, deps: LoginDeps = defaultDeps): void {
  program
    .command("login")
    .description("Sign in through your browser and save a read token to ~/.npmrc")
    .requiredOption("--registry <url>", "registry address, e.g. https://npm.example.com/")
    .option("--scope <scope>", "also route this package scope to the registry, e.g. @acme")
    .option("--npmrc <path>", "write to this file instead of the user .npmrc")
    .option("--no-browser", "print the approval address instead of opening a browser")
    .action(async (options: LoginOptions) => {
      process.exitCode = await login(options, deps);
    });
}

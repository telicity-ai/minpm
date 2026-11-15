import { revokeTokenSql, revokeTokensBySubjectSql } from "@minpm/metadata-d1/token-sql";
import { Command } from "commander";
import { describe, expect, it } from "vitest";
import { createToken, listTokens, registerToken, revokeTokens, type TokenCommandDeps } from "../src/commands/token.ts";
import { relativeTime } from "../src/token/format.ts";
import {
  envWithoutPepper,
  findLocalWrangler,
  WranglerNotStartedError,
  type WranglerResult,
} from "../src/token/wrangler.ts";

const PEPPER = "pepper-value-for-tests";
const PUBLIC_ID = "abcdefghijklmnop";
const SECRET = "S3cretS3cretS3cretS3cretS3cretS3cretS3cret123";
const TOKEN = `minpm_${PUBLIC_ID}_${SECRET}`;
const HASH = "0123456789abcdef".repeat(4);
const NOW = new Date("2026-01-01T00:00:00.000Z");
const DAY = 86_400_000;

// 테스트 안에서 TOKEN_TTL_DAYS 규칙을 흉내 낸다. 실제 구현은 F3(registry-core)가 맡는다.
const TTL = {
  read: { default: 90, max: 180 },
  publish: { default: 30, max: 90 },
  admin: { default: 7, max: 30 },
} as const;

// wrangler d1 execute --json 의 실제 형태(4.161.0 --local 확인): 문장마다 { results, success, meta }.
// 로컬 모드의 meta에는 changes가 없어 revoke는 `RETURNING public_id`로 돌아온 행 수를 센다.
const ok = (results: Record<string, unknown>[] = []) => ({ results, success: true, meta: { duration: 0 } });
const json = (...statements: ReturnType<typeof ok>[]) => JSON.stringify(statements);

function harness(overrides: Partial<TokenCommandDeps> = {}, wrangler: Partial<WranglerResult> | (() => never) = {}) {
  const calls: string[][] = [];
  const out: string[] = [];
  const err: string[] = [];
  const expiryArgs: (number | undefined)[] = [];
  const deps: TokenCommandDeps = {
    runWrangler: async (args) => {
      calls.push(args);
      if (typeof wrangler === "function") return wrangler();
      return { exitCode: 0, stdout: json(ok()), stderr: "", ...wrangler };
    },
    generateToken: async () => ({ token: TOKEN, publicId: PUBLIC_ID, tokenHash: HASH }),
    resolveTokenExpiry: (permission, requestedDays, now) => {
      expiryArgs.push(requestedDays);
      const { default: d, max } = TTL[permission];
      const days = requestedDays ?? d;
      if (days > max) return { ok: false, reason: `expires-in exceeds the ${max} day limit for ${permission}` };
      return { ok: true, expiresAt: new Date(now.getTime() + days * DAY) };
    },
    now: () => NOW,
    env: { TOKEN_PEPPER: PEPPER },
    readFile: async () => `${PEPPER}\n`,
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    ...overrides,
  };
  return { deps, calls, out: () => out.join(""), err: () => err.join(""), expiryArgs };
}

const sqlOf = (calls: string[][]) => calls[0]?.at(-1) ?? "";

describe("token create 실패 안내와 --subject", () => {
  const hint = "may have been written";

  it("wrangler 호출 뒤 실패하면 public id와 확인·회수 안내를 낸다(원문은 없다)", async () => {
    for (const wrangler of [{ exitCode: 1, stderr: "boom" }, { stdout: "not json" }]) {
      const h = harness({}, wrangler);
      expect(await createToken({ label: "ci" }, h.deps)).toBe(1);
      expect(h.out()).toBe("");
      expect(h.err()).toContain(hint);
      expect(h.err()).toContain(`minpm token revoke ${PUBLIC_ID}`);
      expect(h.err()).toContain("minpm token list");
      expect(h.err()).not.toContain(SECRET);
    }
  });

  it("wrangler를 시작하지 못한 실패에는 안내가 없고 stdout이 비어 있다", async () => {
    const h = harness({}, () => {
      throw new WranglerNotStartedError("wrangler was not found.");
    });
    expect(await createToken({ label: "ci" }, h.deps)).toBe(1);
    expect(h.out()).toBe("");
    expect(h.err()).toContain("wrangler was not found.");
    expect(h.err()).not.toContain(hint);
    const l = harness({}, () => {
      throw new WranglerNotStartedError("wrangler was not found.");
    });
    expect(await listTokens({}, l.deps)).toBe(1);
    expect(l.err()).toContain("wrangler was not found.");
  });

  it("wrangler 호출 전 실패에는 안내가 없다", async () => {
    const cases: [Parameters<typeof createToken>[0], Partial<TokenCommandDeps>][] = [
      [{ label: "" }, {}],
      [{ label: "ci", expiresIn: "0" }, {}],
      [{ label: "ci", permission: "admin", expiresIn: "31" }, {}],
      [{ label: "ci" }, { env: {} }],
      [{ label: "a\nb" }, {}],
    ];
    for (const [options, over] of cases) {
      const h = harness(over);
      expect(await createToken(options, h.deps)).toBe(1);
      expect(h.calls).toHaveLength(0);
      expect(h.err()).not.toContain(hint);
    }
  });

  it("빈 --subject는 create·revoke 모두 오류이고 wrangler를 부르지 않는다", async () => {
    const c = harness();
    expect(await createToken({ label: "ci", subject: "  " }, c.deps)).toBe(1);
    expect(c.calls).toHaveLength(0);
    const r = harness();
    expect(await revokeTokens({ subject: "" }, r.deps)).toBe(1);
    expect(r.calls).toHaveLength(0);
    expect(r.err()).toContain("--subject");
  });

  it("--subject는 trim해서 쓴다", async () => {
    const h = harness();
    await createToken({ label: "ci", subject: " bob " }, h.deps);
    expect(sqlOf(h.calls)).toContain("'bob'");
  });
});

describe("--database / --config 검증", () => {
  async function run(argv: string[], h: ReturnType<typeof harness>) {
    const program = new Command().exitOverride();
    registerToken(program, h.deps);
    process.exitCode = undefined;
    await program.parseAsync(["token", ...argv], { from: "user" });
    const code = process.exitCode ?? 0;
    process.exitCode = undefined;
    return code;
  }

  it.each(["-x", "--remote", "--file=/etc/passwd", "", "a b", "a;b"])(
    "create/list/revoke는 --database %j 를 거부한다",
    async (database) => {
      for (const call of [
        (h: ReturnType<typeof harness>) => createToken({ label: "ci", database }, h.deps),
        (h: ReturnType<typeof harness>) => listTokens({ database }, h.deps),
        (h: ReturnType<typeof harness>) => revokeTokens({ id: PUBLIC_ID, database }, h.deps),
      ]) {
        const h = harness();
        expect(await call(h)).toBe(1);
        expect(h.calls).toHaveLength(0);
        expect(h.out()).toBe("");
        expect(h.err()).toContain("--database");
      }
    },
  );

  it.each(["DB", "minpm-db", "minpm_db", "123e4567-e89b-12d3-a456-426614174000"])(
    "--database %s 는 통과한다",
    async (database) => {
      const h = harness();
      expect(await createToken({ label: "ci", database }, h.deps)).toBe(0);
      expect(h.calls[0]?.[2]).toBe(database);
    },
  );

  it("--config가 -로 시작하면 거부하고 정상 경로는 통과한다", async () => {
    for (const config of ["-c", "--remote", "-"]) {
      const h = harness();
      expect(await listTokens({ config }, h.deps)).toBe(1);
      expect(await createToken({ label: "ci", config }, h.deps)).toBe(1);
      expect(await revokeTokens({ id: PUBLIC_ID, config }, h.deps)).toBe(1);
      expect(h.calls).toHaveLength(0);
      expect(h.err()).toContain("./");
    }
    const good = harness({}, { stdout: json(ok([])) });
    expect(await listTokens({ config: "./wrangler.jsonc" }, good.deps)).toBe(0);
    expect(good.calls[0]).toContain("./wrangler.jsonc");
  });

  it("commander는 --database -x 도 --database=-x 도 값으로 받으며 둘 다 검증에서 거부된다", async () => {
    for (const argv of [
      ["list", "--database", "-x"],
      ["list", "--database=-x"],
      ["revoke", "id1", "--database", "--remote"],
    ]) {
      const h = harness();
      expect(await run(argv, h)).toBe(1);
      expect(h.calls).toHaveLength(0);
    }
  });
});

describe("relativeTime 경계", () => {
  const at = (ms: number) => relativeTime(new Date(NOW.getTime() + ms), NOW);
  it("정확히 같거나 ±1ms는 1분 미만 표기이고 같으면 expired다", () => {
    expect(at(0)).toBe("expired <1m ago");
    expect(at(1)).toBe("in <1m");
    expect(at(-1)).toBe("expired <1m ago");
  });
  it("59초/60초, 시간·일 전환", () => {
    expect(at(59_000)).toBe("in <1m");
    expect(at(60_000)).toBe("in 1m");
    expect(at(-60_000)).toBe("expired 1m ago");
    expect(at(3_600_000 - 1)).toBe("in 59m");
    expect(at(3_600_000)).toBe("in 1h");
    expect(at(DAY - 1)).toBe("in 23h");
    expect(at(DAY)).toBe("in 1d");
    expect(at(-DAY)).toBe("expired 1d ago");
  });
});

describe("token create", () => {
  it("wrangler를 shell 없이 인자 배열로 호출한다(remote 기본, database 기본 DB)", async () => {
    const h = harness();
    expect(await createToken({ label: "ci" }, h.deps)).toBe(0);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0]?.slice(0, 5)).toEqual(["d1", "execute", "DB", "--remote", "--json"]);
    expect(h.calls[0]?.at(-2)).toBe("--command");
  });

  it("--database, --local, --config를 반영한다", async () => {
    const h = harness();
    await createToken({ label: "ci", database: "minpm-db", local: true, config: "w.jsonc" }, h.deps);
    expect(h.calls[0]).toEqual([
      "d1",
      "execute",
      "minpm-db",
      "--local",
      "--json",
      "--config",
      "w.jsonc",
      "--command",
      sqlOf(h.calls),
    ]);
  });

  it("SQL에는 해시와 public id만 있고 원문·secret·pepper는 없다", async () => {
    const h = harness();
    await createToken({ label: "ci" }, h.deps);
    const sql = sqlOf(h.calls);
    expect(sql).toContain(HASH);
    expect(sql).toContain(PUBLIC_ID);
    for (const secretText of [TOKEN, SECRET, PEPPER]) {
      expect(h.calls.flat().join("\n")).not.toContain(secretText);
    }
    expect(sql).toContain("'cli'");
  });

  it("stdout은 원문 한 줄뿐이고 stderr에는 원문·해시·pepper가 없다", async () => {
    const h = harness();
    await createToken({ label: "ci", permission: "publish" }, h.deps);
    expect(h.out()).toBe(`${TOKEN}\n`);
    for (const secretText of [TOKEN, SECRET, HASH, PEPPER]) expect(h.err()).not.toContain(secretText);
    expect(h.err()).toContain(PUBLIC_ID);
    expect(h.err()).toContain("cannot be shown again");
  });

  it("옵션을 생략하면 resolveTokenExpiry에 undefined를 넘기고 권한별 기본 만료를 쓴다", async () => {
    const h = harness();
    await createToken({ label: "ci", permission: "admin" }, h.deps);
    expect(h.expiryArgs).toEqual([undefined]);
    const sql = sqlOf(h.calls);
    expect(sql).toContain(String(NOW.getTime() + 7 * DAY));
    expect(sql).toContain(String(NOW.getTime()));
  });

  it("--expires-in 값을 정수로 넘긴다", async () => {
    const h = harness();
    await createToken({ label: "ci", expiresIn: "10" }, h.deps);
    expect(h.expiryArgs).toEqual([10]);
    expect(sqlOf(h.calls)).toContain(String(NOW.getTime() + 10 * DAY));
  });

  it("상한을 넘으면 실패하고 wrangler를 부르지 않으며 stdout이 비어 있다", async () => {
    const h = harness();
    expect(await createToken({ label: "ci", permission: "admin", expiresIn: "31" }, h.deps)).toBe(1);
    expect(h.calls).toHaveLength(0);
    expect(h.out()).toBe("");
    expect(h.err()).toContain("30 day limit");
  });

  it.each(["0", "-1", "abc", "1.5", "", "01", "1e3"])("--expires-in %j 를 거부한다", async (value) => {
    const h = harness();
    expect(await createToken({ label: "ci", expiresIn: value }, h.deps)).toBe(1);
    expect(h.calls).toHaveLength(0);
    expect(h.out()).toBe("");
  });

  it("pepper를 --pepper-file에서 읽고 끝 줄바꿈 하나만 제거한다", async () => {
    const seen: string[] = [];
    const h = harness({
      env: {},
      readFile: async () => "abc \n\n",
      generateToken: async (p) => {
        seen.push(p);
        return { token: TOKEN, publicId: PUBLIC_ID, tokenHash: HASH };
      },
    });
    expect(await createToken({ label: "ci", pepperFile: "/p" }, h.deps)).toBe(0);
    expect(seen).toEqual(["abc \n"]);
    const crlf = harness({
      env: {},
      readFile: async () => "abc\r\n",
      generateToken: async (p) => ({ token: p, publicId: PUBLIC_ID, tokenHash: HASH }),
    });
    await createToken({ label: "ci", pepperFile: "/p" }, crlf.deps);
    expect(crlf.out()).toBe("abc\n");
  });

  it("환경 변수 TOKEN_PEPPER를 쓰고, 없거나 비어 있으면 오류다", async () => {
    for (const env of [{}, { TOKEN_PEPPER: "" }]) {
      const h = harness({ env });
      expect(await createToken({ label: "ci" }, h.deps)).toBe(1);
      expect(h.calls).toHaveLength(0);
      expect(h.out()).toBe("");
      expect(h.err()).toContain("TOKEN_PEPPER");
    }
    const empty = harness({ env: {}, readFile: async () => "\n" });
    expect(await createToken({ label: "ci", pepperFile: "/p" }, empty.deps)).toBe(1);
    const missing = harness({
      env: {},
      readFile: async () => {
        throw new Error("ENOENT");
      },
    });
    expect(await createToken({ label: "ci", pepperFile: "/p" }, missing.deps)).toBe(1);
  });

  it("--scope 여러 개는 scope grant가 되고 생략하면 제한 없음('all')이다", async () => {
    const scoped = harness();
    await createToken({ label: "ci", scope: ["@acme", "@beta", "@acme"] }, scoped.deps);
    expect(sqlOf(scoped.calls)).toContain("'read', 'listed',");
    expect(sqlOf(scoped.calls)).toContain("(VALUES ('scope', '@acme'), ('scope', '@beta'))");
    const open = harness();
    await createToken({ label: "ci" }, open.deps);
    expect(sqlOf(open.calls)).toContain("'read', 'all',");
    expect(sqlOf(open.calls)).not.toContain("token_grants");
    const bad = harness();
    expect(await createToken({ label: "ci", scope: [" "] }, bad.deps)).toBe(1);
    expect(bad.calls).toHaveLength(0);
  });

  it("--subject를 기록한다", async () => {
    const h = harness();
    await createToken({ label: "ci", subject: "alice@example.com" }, h.deps);
    expect(sqlOf(h.calls)).toContain("'alice@example.com'");
  });

  it("wrangler가 실패하면 원문을 어디에도 내지 않고 종료 코드 1이다", async () => {
    const h = harness({}, { exitCode: 1, stderr: "D1_ERROR: boom" });
    expect(await createToken({ label: "ci" }, h.deps)).toBe(1);
    expect(h.out()).toBe("");
    expect(h.err()).toContain("D1_ERROR: boom");
    expect(h.err()).not.toContain(SECRET);
  });

  it("wrangler 출력이 JSON이 아니어도 원문을 내지 않는다", async () => {
    const h = harness({}, { stdout: "not json" });
    expect(await createToken({ label: "ci" }, h.deps)).toBe(1);
    expect(h.out()).toBe("");
  });

  it("label의 작은따옴표는 이스케이프되고 줄바꿈은 사용자 오류다", async () => {
    const h = harness();
    await createToken({ label: "o'brien" }, h.deps);
    expect(sqlOf(h.calls)).toContain("'o''brien'");
    const bad = harness();
    expect(await createToken({ label: "a\nb" }, bad.deps)).toBe(1);
    expect(bad.calls).toHaveLength(0);
    expect(bad.out()).toBe("");
    expect(bad.err()).toContain("Invalid value");
  });
});

const row = (over: Record<string, unknown> = {}) => ({
  public_id: PUBLIC_ID,
  label: "ci",
  subject: null,
  issued_via: "cli",
  permission: "publish",
  package_access: "listed",
  grants_json: JSON.stringify([["scope", "@acme"]]),
  expires_at: NOW.getTime() + 12 * DAY,
  revoked_at: null,
  created_at: NOW.getTime() - DAY,
  ...over,
});

describe("token list", () => {
  it("표로 출력하고 상태·남은 기간을 계산한다", async () => {
    const rows = [
      row(),
      row({
        public_id: "expiredexpired01",
        expires_at: NOW.getTime() - 3 * DAY,
        permission: "read",
        package_access: "all",
        grants_json: "[]",
      }),
      row({ public_id: "revokedrevoked01", revoked_at: NOW.getTime() - 1000 }),
      row({ public_id: "hoursleft0000001", expires_at: NOW.getTime() + 5 * 3_600_000 }),
    ];
    const h = harness({}, { stdout: json(ok(rows)) });
    expect(await listTokens({}, h.deps)).toBe(0);
    expect(sqlOf(h.calls)).toContain("SELECT");
    const text = h.out();
    expect(text).toMatch(/^ID\s+LABEL\s+SUBJECT\s+PERMISSION\s+SCOPES\s+STATUS\s+EXPIRES\s+CREATED/);
    const lines = text.split("\n");
    expect(lines[1]).toMatch(
      /abcdefghijklmnop\s+ci\s+-\s+publish\s+@acme\s+active\s+2026-01-13T00:00:00.000Z \(in 12d\)/,
    );
    expect(lines[2]).toMatch(/expiredexpired01.*\*\s+expired\s+.*\(expired 3d ago\)/);
    expect(lines[3]).toMatch(/revokedrevoked01.*revoked/);
    expect(lines[4]).toContain("(in 5h)");
  });

  it("알려지지 않은 열(token_hash)은 출력하지 않는다", async () => {
    const h = harness({}, { stdout: json(ok([row({ token_hash: HASH })])) });
    await listTokens({}, h.deps);
    expect(h.out()).not.toContain(HASH);
  });

  it("제어 문자를 치환한다", async () => {
    const h = harness({}, { stdout: json(ok([row({ label: "evil\u001b[31mred\nx", subject: "s\u0007" })])) });
    await listTokens({}, h.deps);
    // biome-ignore lint/suspicious/noControlCharactersInRegex: 제어 문자 부재를 확인한다
    expect(h.out()).not.toMatch(/[\u0000-\u0009\u000b-\u001f]/);
    expect(h.out()).toContain("evil?[31mred?x");
  });

  it("패키지 grant와 빈 목록을 구분해 보여 준다", async () => {
    const rows = [
      row({ public_id: "oidcoidcoidc0001", grants_json: JSON.stringify([["package", "@acme/ui"]]) }),
      row({ public_id: "nothingallowed01", grants_json: "[]" }),
    ];
    const h = harness({}, { stdout: json(ok(rows)) });
    expect(await listTokens({}, h.deps)).toBe(0);
    expect(h.out()).toMatch(/oidcoidcoidc0001.*publish\s+@acme\/ui\s+active/);
    expect(h.out()).toMatch(/nothingallowed01.*publish\s+\(none\)\s+active/);
  });

  it("권한 열이 깨진 행도 표시하고 나머지는 정상 출력한다", async () => {
    const rows = [
      row({ permission: null, package_access: "weird" }),
      row({ public_id: "badgrants0000001", grants_json: "{broken" }),
      row({ public_id: "goodgoodgood0001" }),
    ];
    const h = harness({}, { stdout: json(ok(rows)) });
    expect(await listTokens({}, h.deps)).toBe(0);
    expect(h.out()).toMatch(/abcdefghijklmnop.*\?\s+\?\s+active/);
    expect(h.out()).toMatch(/badgrants0000001.*publish\s+\?\s+active/);
    expect(h.out()).toContain("goodgoodgood0001");
  });

  it("빈 목록과 JSON이 아닌 출력, wrangler 실패를 처리한다", async () => {
    const empty = harness({}, { stdout: json(ok([])) });
    expect(await listTokens({}, empty.deps)).toBe(0);
    expect(empty.out()).toBe("No tokens.\n");
    const bad = harness({}, { stdout: "oops" });
    expect(await listTokens({}, bad.deps)).toBe(1);
    expect(bad.err()).toContain("JSON");
    const failed = harness({}, { exitCode: 2, stderr: "no auth" });
    expect(await listTokens({}, failed.deps)).toBe(1);
    expect(failed.err()).toContain("no auth");
  });
});

describe("token revoke", () => {
  // RETURNING public_id: 회수된 행이 results에 돌아온다(wrangler 4.161.0 local 확인 형태).
  const returned = (...ids: string[]) => json(ok(ids.map((public_id) => ({ public_id }))));

  it("id로 회수하고 SQL은 token-sql이 만든 그대로다", async () => {
    const h = harness({}, { stdout: returned(PUBLIC_ID) });
    expect(await revokeTokens({ id: PUBLIC_ID }, h.deps)).toBe(0);
    expect(sqlOf(h.calls)).toBe(revokeTokenSql(PUBLIC_ID, NOW));
    expect(sqlOf(h.calls)).toContain("RETURNING public_id");
    expect(h.out()).toBe("Revoked 1 token(s)\n");
  });

  it("--subject로 회수하고 개수와 회수된 id를 보고한다(제어 문자 치환)", async () => {
    const h = harness({}, { stdout: returned("aaaa", "bb\u001bbb", "cccc") });
    expect(await revokeTokens({ subject: "alice" }, h.deps)).toBe(0);
    expect(sqlOf(h.calls)).toBe(revokeTokensBySubjectSql("alice", NOW));
    expect(h.out()).toBe("Revoked 3 token(s)\n  aaaa\n  bb?bb\n  cccc\n");
  });

  it("id와 --subject를 둘 다 주거나 둘 다 없으면 오류이고 wrangler를 부르지 않는다", async () => {
    for (const options of [{ id: PUBLIC_ID, subject: "a" }, {}]) {
      const h = harness();
      expect(await revokeTokens(options, h.deps)).toBe(1);
      expect(h.calls).toHaveLength(0);
      expect(h.err()).toContain("exactly one");
    }
  });

  it("회수된 행이 0건이면 종료 코드 1이다", async () => {
    const h = harness({}, { stdout: returned() });
    expect(await revokeTokens({ id: "nope" }, h.deps)).toBe(1);
    expect(h.out()).toBe("");
    expect(h.err()).toContain("no matching");
  });

  it("주입 문자열은 이스케이프되어 들어간다", async () => {
    const h = harness({}, { stdout: returned() });
    await revokeTokens({ subject: "x' OR '1'='1" }, h.deps);
    expect(sqlOf(h.calls)).toContain("'x'' OR ''1''=''1'");
  });

  it("행에 public_id가 없으면 오류다", async () => {
    const h = harness({}, { stdout: json(ok([{ other: 1 }])) });
    expect(await revokeTokens({ id: PUBLIC_ID }, h.deps)).toBe(1);
  });
});

describe("registerToken (commander)", () => {
  async function run(argv: string[], h: ReturnType<typeof harness>) {
    const program = new Command().exitOverride();
    registerToken(program, h.deps);
    process.exitCode = undefined;
    await program.parseAsync(["token", ...argv], { from: "user" });
    const code = process.exitCode ?? 0;
    process.exitCode = undefined;
    return code;
  }

  it("create", async () => {
    const h = harness();
    const code = await run(
      [
        "create",
        "--label",
        "ci",
        "--permission",
        "publish",
        "--scope",
        "@a",
        "@b",
        "--expires-in",
        "5",
        "--subject",
        "bob",
        "--local",
        "--database",
        "X",
      ],
      h,
    );
    expect(code).toBe(0);
    expect(h.calls[0]?.slice(0, 4)).toEqual(["d1", "execute", "X", "--local"]);
    expect(sqlOf(h.calls)).toContain("('scope', '@a'), ('scope', '@b')");
    expect(h.out()).toBe(`${TOKEN}\n`);
  });

  it("list", async () => {
    const h = harness({}, { stdout: json(ok([row()])) });
    expect(await run(["list"], h)).toBe(0);
    expect(h.out()).toContain(PUBLIC_ID);
  });

  it("revoke(id, --subject)", async () => {
    const h = harness({}, { stdout: json(ok([{ public_id: PUBLIC_ID }])) });
    expect(await run(["revoke", PUBLIC_ID], h)).toBe(0);
    expect(h.out()).toBe("Revoked 1 token(s)\n");
    const s = harness({}, { stdout: json(ok([{ public_id: "a" }, { public_id: "b" }])) });
    expect(await run(["revoke", "--subject", "bob"], s)).toBe(0);
    expect(await run(["revoke"], harness())).toBe(1);
  });
});

describe("기본 wrangler 실행기 보조 함수", () => {
  it("findLocalWrangler는 위로 올라가며 node_modules/.bin/wrangler를 찾는다", () => {
    const found = findLocalWrangler("/a/b/c", (p) => p === "/a/node_modules/.bin/wrangler");
    expect(found).toBe("/a/node_modules/.bin/wrangler");
    expect(findLocalWrangler("/a/b", () => false)).toBeNull();
  });

  it("envWithoutPepper는 TOKEN_PEPPER만 뺀다", () => {
    expect(envWithoutPepper({ TOKEN_PEPPER: "x", PATH: "/bin" })).toEqual({ PATH: "/bin" });
  });
});

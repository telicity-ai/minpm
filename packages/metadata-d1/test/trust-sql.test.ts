import type { TrustedPublisherRecord } from "@minpm/storage-ports";
import { describe, expect, it } from "vitest";
import { deleteTrustedPublisherSql, insertTrustedPublisherSql, listTrustedPublishersSql } from "../src/trust-sql.ts";

const record = (overrides: Partial<Omit<TrustedPublisherRecord, "id">> = {}): Omit<TrustedPublisherRecord, "id"> => ({
  packageName: "@acme/ui",
  provider: "github",
  owner: "acme",
  repository: "ui",
  workflow: "release.yml",
  environment: null,
  createdAt: new Date(1_700_000_000_000),
  ...overrides,
});

const INJECTION = "'); DROP TABLE trusted_publishers; --";

describe("insertTrustedPublisherSql", () => {
  it("패키지당 상한을 조건으로 한 줄짜리 INSERT를 만든다", () => {
    const sql = insertTrustedPublisherSql(record(), 10);
    expect(sql).toBe(
      "INSERT INTO trusted_publishers (package_name, provider, owner, repository, workflow, environment, created_at) SELECT '@acme/ui', 'github', 'acme', 'ui', 'release.yml', NULL, 1700000000000 WHERE (SELECT COUNT(*) FROM trusted_publishers WHERE package_name = '@acme/ui') < 10 RETURNING id",
    );
    expect(sql).not.toMatch(/[\r\n]/);
  });

  it("environment가 있으면 리터럴로 넣는다", () => {
    expect(insertTrustedPublisherSql(record({ environment: "npm release" }), 10)).toContain(
      "'release.yml', 'npm release', 1700000000000",
    );
  });

  it("작은따옴표를 이스케이프하고 제어 문자를 거부한다", () => {
    expect(insertTrustedPublisherSql(record({ environment: INJECTION }), 10)).toContain(
      "'''); DROP TABLE trusted_publishers; --'",
    );
    expect(() => insertTrustedPublisherSql(record({ owner: "a\nb" }), 10)).toThrow(/owner/);
    expect(() => insertTrustedPublisherSql(record({ workflow: "a\u0000b" }), 10)).toThrow(/workflow/);
  });

  it("모르는 provider와 정수가 아닌 상한을 거부한다", () => {
    expect(() => insertTrustedPublisherSql(record({ provider: "gitlab" as never }), 10)).toThrow(/provider/);
    expect(() => insertTrustedPublisherSql(record(), 1.5)).toThrow(/maxPerPackage/);
    expect(() => insertTrustedPublisherSql(record(), "10; DROP" as never)).toThrow(/maxPerPackage/);
  });
});

describe("listTrustedPublishersSql", () => {
  it("전체 또는 한 패키지의 정책을 결정적 순서로 조회한다", () => {
    expect(listTrustedPublishersSql()).toBe(
      "SELECT id, package_name, provider, owner, repository, workflow, environment, created_at FROM trusted_publishers ORDER BY package_name, id",
    );
    expect(listTrustedPublishersSql("@o'x/y")).toContain("WHERE package_name = '@o''x/y' ORDER BY");
  });
});

describe("deleteTrustedPublisherSql", () => {
  it("정수 id만 받는다", () => {
    expect(deleteTrustedPublisherSql(3)).toBe("DELETE FROM trusted_publishers WHERE id = 3 RETURNING id, package_name");
    expect(() => deleteTrustedPublisherSql(Number.NaN)).toThrow(/id/);
    expect(() => deleteTrustedPublisherSql("1 OR 1=1" as never)).toThrow(/id/);
  });
});

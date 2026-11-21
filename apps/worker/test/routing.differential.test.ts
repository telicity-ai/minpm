import { describe, expect, it } from "vitest";
import { routes } from "../src/routes/index.ts";
import { matchRoute, ROUTE_PERMISSIONS } from "./support/legacy-router.ts";
import { type Outcome, probe } from "./support/probe.ts";

/**
 * Feeds the same input to the hand-rolled router from before the Hono move (the oracle) and the real pipeline
 * (path normalization + Hono + 405 + name validation) and compares the results. Catches encoding regressions
 * (double decoding, reserved-segment bypass, broken encoding accepted) beyond cases a person thought of.
 * Look here first when upgrading Hono or changing routes.
 */

function legacy(method: string, path: string): Outcome {
  // Passes a pathname that went through the URL parser, as a real request would.
  const match = matchRoute(method, new URL(`https://registry.test${path}`).pathname);
  switch (match.kind) {
    case "route": {
      const { name, ...rest } = match.route;
      return { kind: "route", route: { name, ...rest } };
    }
    case "bad-request":
      return { kind: "bad-request", reason: match.reason };
    default:
      return match;
  }
}

/** Serializes with sorted keys so comparison does not depend on key order. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

describe("route declarations ↔ oracle", () => {
  it("route names and required permissions match", () => {
    const declared = Object.fromEntries(routes.map((route) => [route.name, route.permission]));
    expect(declared).toEqual(ROUTE_PERMISSIONS);
  });
});

describe("differential test: matches the oracle", () => {
  const TOKENS = [
    "-", "@acme", "@", "acme", "ui", "left-pad", "package", "dist-tags", "beta", "ping", "whoami", "1.0.0", "ui-1.0.0.tgz",
    "%2f", "%2F", "%252f", "%25", "%2e", "%2e%2e", ".", "..", "%00", "%5c", "%20", "%zz", "%", "é", "%C3%A9", "__proto__",
    "", "~", "a b", "%40acme", "%2d", "%2D", "JSONStream", "+", "%2B",
  ]; // biome-ignore format: token table
  // HEAD has no response body, so its result cannot be compared; routing.test.ts covers it separately. workerd accepts only standard methods.
  const METHODS = ["GET", "PUT", "DELETE", "POST", "OPTIONS", "PATCH"];

  /** Fixed-seed linear congruential generator. A failure can rebuild the same input. */
  function* randomRequests(count: number): Generator<[string, string]> {
    let seed = 20260101;
    const next = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    };
    for (let i = 0; i < count; i++) {
      let path = "";
      for (let segments = 1 + next(5); segments > 0; segments--) {
        let segment = "";
        for (let parts = 1 + next(3); parts > 0; parts--) {
          segment += TOKENS[next(TOKENS.length)];
        }
        path += `/${segment}`;
      }
      yield [METHODS[next(METHODS.length)] as string, path];
    }
  }

  it("all 20,000 random paths produce the same result", async () => {
    const mismatches: string[] = [];
    for (const [method, path] of randomRequests(20_000)) {
      const actual = await probe(method, path);
      const expected = legacy(method, path);
      if (canonical(actual) !== canonical(expected)) {
        mismatches.push(`${method} ${path}\n  oracle ${canonical(expected)}\n  actual ${canonical(actual)}`);
      }
    }
    expect(mismatches.slice(0, 10), `${mismatches.length} mismatches`).toEqual([]);
  });
});

describe("differential test: OIDC exchange paths (ADR-07)", () => {
  // Random paths have at most 5 segments, so they never hit the 8-segment exchange path. Encoding variants are compared as fixed cases.
  const BASE = "/-/npm/v1/oidc/token/exchange/package";
  const PATHS = [
    `${BASE}/@acme%2fui`,
    `${BASE}/@acme%2Fui`,
    `${BASE}/@acme/ui`,
    `${BASE}/%40acme%2fui`,
    `${BASE}/left-pad`,
    `${BASE}/@acme%252fui`,
    `${BASE}/@acme`,
    `${BASE}/@acme/ui/extra`,
    `${BASE}/@acme%2fUI`,
    `${BASE}/%2e%2e`,
    `${BASE}`,
    "/-/npm/v1/oidc/token/exchange/@acme%2fui",
    "/-/npm/v1/oidc/token/exchange/package%2f@acme%2fui",
    "/-/npm/v2/oidc/token/exchange/package/@acme%2fui",
    "/-/NPM/v1/oidc/token/exchange/package/@acme%2fui",
    "/-%2fnpm/v1/oidc/token/exchange/package/@acme%2fui",
    "/%2d/npm/v1/oidc/token/exchange/package/@acme%2fui",
    "/-/npm/v1/oidc/token/exchange/package/@acme%2fui%00",
  ];

  it.each(PATHS.flatMap((path) => ["POST", "GET", "PUT"].map((method) => [method, path] as const)))(
    "%s %s",
    async (method, path) => {
      expect(canonical(await probe(method, path))).toBe(canonical(legacy(method, path)));
    },
  );

  it("a well-formed path selects oidc.exchange and collapses the name into one segment", async () => {
    expect(await probe("POST", `${BASE}/@acme%2fui`)).toMatchObject({
      kind: "route",
      route: { name: "oidc.exchange", pkg: { name: "@acme/ui" } },
    });
  });
});

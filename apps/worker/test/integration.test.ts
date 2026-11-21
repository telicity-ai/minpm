import { env, exports } from "cloudflare:workers";
import { insertTokenSql, revokeTokenSql } from "@minpm/metadata-d1/token-sql";
import { generateToken, resolveTokenExpiry } from "@minpm/registry-core";
import { describe, expect, it } from "vitest";
import { buildPublishBody, buildTarball, sha1Hex, sha512Integrity } from "./support/publish-fixture.ts";

/**
 * Integration test that chains F1–F6. Runs through the real worker entry (`exports.default.fetch`) and
 * the real D1AuthStore, D1MetadataStore, and R2BindingBlobStore (src/deps.ts). Does not use in-memory stand-ins.
 * D1/R2 state is shared across tests, so each test makes its scope and token unique.
 */

const BASE = "https://registry.test";
const ABBREVIATED = "application/vnd.npm.install-v1+json";
const DAY = 86_400_000;

type Permission = "read" | "publish" | "admin";

const uniqueScope = () => `@t${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;

interface SeedOptions {
  permission?: Permission;
  packageScopes?: string[] | null;
  expiresAt?: Date;
  pepper?: string;
  label?: string;
}

/** Does what the operator CLI does: creates a token and runs insertTokenSql against D1. */
async function seedToken(options: SeedOptions = {}) {
  const generated = await generateToken(options.pepper ?? env.TOKEN_PEPPER);
  const permission = options.permission ?? "publish";
  const now = new Date();
  const expiry = resolveTokenExpiry(permission, undefined, now);
  if (!expiry.ok) throw new Error(expiry.reason);
  const label = options.label ?? `label-${crypto.randomUUID()}`;
  await env.DB.exec(
    insertTokenSql({
      publicId: generated.publicId,
      tokenHash: generated.tokenHash,
      label,
      subject: `subject-${crypto.randomUUID()}`,
      issuedVia: "cli",
      permission,
      grants: options.packageScopes ? { scopes: options.packageScopes, packages: [] } : null,
      createdAt: now,
      expiresAt: options.expiresAt ?? expiry.expiresAt,
      revokedAt: null,
    }),
  );
  return { token: generated.token, publicId: generated.publicId, label };
}

function call(path: string, init: RequestInit & { token?: string; accept?: string } = {}): Promise<Response> {
  const { token, accept, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (token !== undefined) headers.set("authorization", `Bearer ${token}`);
  if (accept !== undefined) headers.set("accept", accept);
  return exports.default.fetch(`${BASE}${path}`, { ...rest, headers });
}

function publish(path: string, body: unknown, token?: string): Promise<Response> {
  return call(path, {
    method: "PUT",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    ...(token !== undefined ? { token } : {}),
  });
}

/** Turns `@scope/name` into the `@scope%2fname` path npm sends. */
const encodedPath = (name: string) => `/${name.replace("/", "%2f")}`;

function expectUnauthorized(res: Response) {
  expect(res.status).toBe(401);
  expect(res.headers.get("www-authenticate")).toMatch(/^Bearer/);
}

describe("environment", () => {
  it("TOKEN_PEPPER is injected as a non-empty value", () => {
    expect(typeof env.TOKEN_PEPPER).toBe("string");
    expect(env.TOKEN_PEPPER.length).toBeGreaterThan(0);
  });
});

describe("authentication: real D1 token rows", () => {
  it("whoami is 200 with a valid token and username is the label", async () => {
    const { token, label } = await seedToken({ permission: "read" });
    const res = await call("/-/whoami", { token });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ username: label });
  });

  it("an expired token is 401", async () => {
    const { token } = await seedToken({ expiresAt: new Date(Date.now() - DAY) });
    expectUnauthorized(await call("/-/whoami", { token }));
  });

  it("revoking with revokeTokenSql turns a token that was 200 into 401", async () => {
    const { token, publicId } = await seedToken();
    expect((await call("/-/whoami", { token })).status).toBe(200);
    const revoked = await env.DB.prepare(revokeTokenSql(publicId, new Date())).all<{ public_id: string }>();
    expect(revoked.results.map((r) => r.public_id)).toEqual([publicId]);
    expectUnauthorized(await call("/-/whoami", { token }));
  });

  it("a token made with a different pepper (hash mismatch) is 401", async () => {
    const { token } = await seedToken({ pepper: `other-${crypto.randomUUID()}` });
    expectUnauthorized(await call("/-/whoami", { token }));
  });

  it("a public id that is not in D1 is 401", async () => {
    const { token } = await generateToken(env.TOKEN_PEPPER);
    expectUnauthorized(await call("/-/whoami", { token }));
  });

  it("PUT with a read token is 403", async () => {
    const scope = uniqueScope();
    const name = `${scope}/ui`;
    const { token } = await seedToken({ permission: "read" });
    const tarball = await buildTarball(name, "1.0.0");
    const res = await publish(encodedPath(name), await buildPublishBody(name, "1.0.0", tarball), token);
    expect(res.status).toBe(403);
  });

  it("a token limited by packageScopes is 403 on another scope and 200 on its own", async () => {
    const own = uniqueScope();
    const other = uniqueScope();
    const { token } = await seedToken({ permission: "publish", packageScopes: [own] });

    const otherName = `${other}/ui`;
    const denied = await publish(
      encodedPath(otherName),
      await buildPublishBody(otherName, "1.0.0", await buildTarball(otherName, "1.0.0")),
      token,
    );
    expect(denied.status).toBe(403);

    const ownName = `${own}/ui`;
    const allowed = await publish(
      encodedPath(ownName),
      await buildPublishBody(ownName, "1.0.0", await buildTarball(ownName, "1.0.0")),
      token,
    );
    expect(allowed.status).toBe(200);
  });
});

describe("publish -> read round trip", () => {
  it("a published package comes back as packument, abbreviated packument, manifest, and tarball with the same bytes and hashes", async () => {
    const scope = uniqueScope();
    const name = `${scope}/ui`;
    const version = "1.0.0";
    const { token } = await seedToken({ permission: "publish" });
    const tarball = await buildTarball(name, version);
    const integrity = await sha512Integrity(tarball);
    const shasum = await sha1Hex(tarball);
    const tarballUrl = `${BASE}/${scope}/ui/-/ui-${version}.tgz`;

    const put = await publish(encodedPath(name), await buildPublishBody(name, version, tarball), token);
    expect(put.status).toBe(200);
    expect(await put.json()).toEqual({ ok: true });

    const full = await call(encodedPath(name), { token });
    expect(full.status).toBe(200);
    expect(full.headers.get("cache-control")).toBe("private, no-store");
    const fullBody = (await full.json()) as {
      name: string;
      "dist-tags": Record<string, string>;
      versions: Record<string, { dist: Record<string, string> }>;
    };
    expect(fullBody.name).toBe(name);
    expect(fullBody["dist-tags"].latest).toBe(version);
    expect(fullBody.versions[version]?.dist).toMatchObject({ integrity, shasum, tarball: tarballUrl });

    const abbreviated = await call(encodedPath(name), { token, accept: ABBREVIATED });
    expect(abbreviated.status).toBe(200);
    expect(abbreviated.headers.get("content-type")).toContain("application/vnd.npm.install-v1+json");
    const abbrBody = (await abbreviated.json()) as typeof fullBody;
    expect(abbrBody["dist-tags"].latest).toBe(version);
    expect(abbrBody.versions[version]?.dist).toMatchObject({ integrity, shasum, tarball: tarballUrl });

    const manifest = await call(`${encodedPath(name)}/${version}`, { token });
    expect(manifest.status).toBe(200);
    const manifestBody = (await manifest.json()) as { name: string; version: string; dist: Record<string, string> };
    expect(manifestBody).toMatchObject({ name, version });
    expect(manifestBody.dist).toMatchObject({ integrity, shasum, tarball: tarballUrl });

    // GET dist.tarball as-is
    const tgz = await call(new URL(manifestBody.dist.tarball as string).pathname, { token });
    expect(tgz.status).toBe(200);
    expect(tgz.headers.get("cache-control")).toBe("private, no-store");
    const bytes = new Uint8Array(await tgz.arrayBuffer());
    expect(bytes).toEqual(tarball);
    expect(tgz.headers.get("content-length")).toBe(String(tarball.byteLength));
  });

  it("a Range request returns 206, Content-Range, and those bytes", async () => {
    const scope = uniqueScope();
    const name = `${scope}/range`;
    const { token } = await seedToken();
    const tarball = await buildTarball(name, "1.0.0");
    expect((await publish(encodedPath(name), await buildPublishBody(name, "1.0.0", tarball), token)).status).toBe(200);

    const res = await call(`/${scope}/range/-/range-1.0.0.tgz`, { token, headers: { range: "bytes=2-9" } });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(`bytes 2-9/${tarball.byteLength}`);
    expect(res.headers.get("content-length")).toBe("8");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(tarball.slice(2, 10));
  });

  it("republishing the same version is 409, and publishing another version puts both versions on the packument", async () => {
    const scope = uniqueScope();
    const name = `${scope}/multi`;
    const { token } = await seedToken();
    const v1 = await buildTarball(name, "1.0.0");
    expect((await publish(encodedPath(name), await buildPublishBody(name, "1.0.0", v1), token)).status).toBe(200);

    const again = await publish(encodedPath(name), await buildPublishBody(name, "1.0.0", v1), token);
    expect(again.status).toBe(409);

    const v2 = await buildTarball(name, "1.1.0", "second");
    expect((await publish(encodedPath(name), await buildPublishBody(name, "1.1.0", v2), token)).status).toBe(200);

    const res = await call(encodedPath(name), { token });
    const body = (await res.json()) as { versions: Record<string, unknown>; "dist-tags": Record<string, string> };
    expect(Object.keys(body.versions).sort()).toEqual(["1.0.0", "1.1.0"]);
    expect(body["dist-tags"].latest).toBe("1.1.0");
  });

  it("packument and tarball without a token are 401 and private, no-store", async () => {
    const scope = uniqueScope();
    const name = `${scope}/anon`;
    const { token } = await seedToken();
    const tarball = await buildTarball(name, "1.0.0");
    expect((await publish(encodedPath(name), await buildPublishBody(name, "1.0.0", tarball), token)).status).toBe(200);

    for (const path of [encodedPath(name), `/${scope}/anon/-/anon-1.0.0.tgz`]) {
      const res = await call(path);
      expectUnauthorized(res);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
    }
  });

  it("can also be read through the unencoded /@scope/name path", async () => {
    const scope = uniqueScope();
    const name = `${scope}/plain`;
    const { token } = await seedToken();
    const tarball = await buildTarball(name, "1.0.0");
    expect((await publish(encodedPath(name), await buildPublishBody(name, "1.0.0", tarball), token)).status).toBe(200);

    const res = await call(`/${name}`, { token });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { name: string }).name).toBe(name);
  });
});

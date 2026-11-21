import { env } from "cloudflare:workers";
import { createMemoryPorts, sha512Sri } from "@minpm/protocol-tests/memory";
import { type PackageName, parsePackageName, type RegistryDeps } from "@minpm/registry-core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RequestContext } from "../src/context.ts";
import { packument, versionManifest } from "../src/routes/packument.ts";
import { createTestApp, principal } from "./support/app-harness.ts";

const ABBREVIATED = "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8, */*";
const T0 = new Date("2026-01-01T00:00:00.000Z");
const BODY = "0123456789";

interface SeedOptions {
  name?: string;
  version?: string;
  body?: string;
  manifest?: Record<string, unknown>;
  staging?: boolean;
  skipBlob?: boolean;
}

async function sha1Hex(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-1", bytes as Uint8Array<ArrayBuffer>));
  return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function seed(deps: RegistryDeps, options: SeedOptions = {}) {
  const name = options.name ?? "@acme/ui";
  const version = options.version ?? "1.0.0";
  const bytes = new TextEncoder().encode(options.body ?? BODY);
  const integrity = await sha512Sri(bytes);
  const key = `blobs/sha512/${name.replace(/\W/g, "_")}-${version}.tgz`;
  const reservation = await deps.metadata.reserveVersion({
    packageName: name,
    version,
    visibility: "private",
    manifest: options.manifest ?? { name, version, description: "desc", scripts: { build: "tsc" } },
    blob: { key, integrity, shasum: await sha1Hex(bytes), sizeBytes: bytes.byteLength },
    now: T0,
    leaseMs: 60_000,
  });
  if (!options.skipBlob) {
    await deps.blobs.putIfAbsent(key, bytes, { integrity, sizeBytes: bytes.byteLength });
  }
  if (!options.staging) {
    await deps.metadata.commitVersion({
      reservationId: reservation.reservationId,
      packageName: name,
      version,
      distTags: ["latest"],
      now: T0,
    });
  }
}

/** An octet-stream response warns on `.text()`, so read the bytes and decode them. */
async function bodyText(res: Response): Promise<string> {
  return new TextDecoder().decode(await res.arrayBuffer());
}

/** Counts `cancel()` calls on the stream `blobs.get` returns. */
function observeCancels(inner: RegistryDeps) {
  let cancelled = 0;
  const observed: RegistryDeps = {
    metadata: inner.metadata,
    blobs: {
      putIfAbsent: (...a) => inner.blobs.putIfAbsent(...a),
      head: (k) => inner.blobs.head(k),
      delete: (k) => inner.blobs.delete(k),
      get: async (key, range) => {
        const stored = await inner.blobs.get(key, range);
        if (stored === null) {
          return null;
        }
        const original = stored.body;
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new Uint8Array(1));
          },
          cancel(reason) {
            cancelled++;
            return original.cancel(reason);
          },
        });
        return { ...stored, body };
      },
    },
  };
  return { deps: observed, cancelled: () => cancelled, reset: () => (cancelled = 0) };
}

let deps: RegistryDeps;
let app: ReturnType<typeof createTestApp>;

beforeEach(() => {
  const { blobs, metadata } = createMemoryPorts();
  deps = { blobs, metadata };
  app = createTestApp({ principal: principal("read"), deps });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("packument", () => {
  it("a scoped name is 200 in both the %2f form and the slash form", async () => {
    await seed(deps);
    for (const path of ["/@acme%2fui", "/@acme/ui"]) {
      const res = await app.send("GET", path);
      expect(res.status, path).toBe(200);
      expect(((await res.json()) as { name: string }).name).toBe("@acme/ui");
    }
  });

  it("an unscoped package", async () => {
    await seed(deps, { name: "left-pad", version: "2.0.0" });
    const res = await app.send("GET", "/left-pad");
    expect(res.status).toBe(200);
    const doc = (await res.json()) as { versions: Record<string, { dist: { tarball: string } }> };
    expect(doc.versions["2.0.0"]?.dist.tarball).toBe("https://registry.test/left-pad/-/left-pad-2.0.0.tgz");
  });

  it("full packument headers and body", async () => {
    await seed(deps);
    const res = await app.send("GET", "/@acme%2fui");
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("vary")).toBe("Accept");
    expect(res.headers.get("etag")).toMatch(/^W\//);
    expect(res.headers.get("last-modified")).toBe(T0.toUTCString());
    const doc = (await res.json()) as {
      "dist-tags": Record<string, string>;
      versions: Record<string, Record<string, unknown>>;
    };
    expect(doc["dist-tags"]).toEqual({ latest: "1.0.0" });
    expect(doc.versions["1.0.0"]).toMatchObject({
      description: "desc",
      dist: { tarball: "https://registry.test/@acme/ui/-/ui-1.0.0.tgz" },
    });
  });

  it("the abbreviated packument is vnd.npm.install-v1+json and contains only the needed fields", async () => {
    await seed(deps);
    const res = await app.send("GET", "/@acme%2fui", { headers: { accept: ABBREVIATED } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/vnd.npm.install-v1+json");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const doc = (await res.json()) as { modified: string; versions: Record<string, Record<string, unknown>> };
    expect(doc.modified).toBe(T0.toISOString());
    expect(doc.versions["1.0.0"]).not.toHaveProperty("description");
    expect(doc.versions["1.0.0"]).not.toHaveProperty("scripts");
    expect(doc.versions["1.0.0"]?.dist).toMatchObject({
      tarball: "https://registry.test/@acme/ui/-/ui-1.0.0.tgz",
    });
  });

  it("the full and abbreviated ETags differ", async () => {
    await seed(deps);
    const full = await app.send("GET", "/@acme%2fui");
    const abbreviated = await app.send("GET", "/@acme%2fui", { headers: { accept: ABBREVIATED } });
    expect(full.headers.get("etag")).not.toBe(abbreviated.headers.get("etag"));
  });

  it("a matching If-None-Match is a bodyless 304 (weak comparison, list, *)", async () => {
    await seed(deps);
    const etag = (await app.send("GET", "/@acme%2fui")).headers.get("etag") as string;
    const bare = etag.replace(/^W\//, "");
    for (const header of [etag, bare, `"other", ${etag}`, "*"]) {
      const res = await app.send("GET", "/@acme%2fui", { headers: { "if-none-match": header } });
      expect(res.status, header).toBe(304);
      expect(await res.text()).toBe("");
      expect(res.headers.get("etag")).toBe(etag);
      expect(res.headers.get("vary")).toBe("Accept");
      expect(res.headers.get("cache-control")).toBe("private, no-store");
    }
  });

  it("a different If-None-Match is 200, and requesting the abbreviated form with the full ETag is also 200", async () => {
    await seed(deps);
    const etag = (await app.send("GET", "/@acme%2fui")).headers.get("etag") as string;
    expect((await app.send("GET", "/@acme%2fui", { headers: { "if-none-match": 'W/"nope"' } })).status).toBe(200);
    const res = await app.send("GET", "/@acme%2fui", { headers: { "if-none-match": etag, accept: ABBREVIATED } });
    expect(res.status).toBe(200);
  });

  it("a missing package and a package that has only STAGING are 404", async () => {
    await seed(deps, { name: "@acme/staged", staging: true });
    for (const path of ["/@acme%2fnone", "/@acme%2fstaged"]) {
      const res = await app.send("GET", path);
      expect(res.status, path).toBe(404);
      expect(await res.json()).toEqual({ error: "not found" });
    }
  });

  it("HEAD stays 405", async () => {
    await seed(deps);
    expect((await app.send("HEAD", "/@acme%2fui")).status).toBe(405);
    expect((await app.send("HEAD", "/@acme%2fui/1.0.0")).status).toBe(405);
  });
});

describe("version manifest", () => {
  it("an AVAILABLE version is 200 and includes dist", async () => {
    await seed(deps);
    const res = await app.send("GET", "/@acme%2fui/1.0.0");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const doc = (await res.json()) as { name: string; version: string; dist: { tarball: string; integrity: string } };
    expect(doc).toMatchObject({ name: "@acme/ui", version: "1.0.0" });
    expect(doc.dist.tarball).toBe("https://registry.test/@acme/ui/-/ui-1.0.0.tgz");
    expect(doc.dist.integrity).toMatch(/^sha512-/);
  });

  it("a missing version and a STAGING version are 404", async () => {
    await seed(deps);
    await seed(deps, { version: "2.0.0", staging: true });
    expect((await app.send("GET", "/@acme%2fui/9.9.9")).status).toBe(404);
    expect((await app.send("GET", "/@acme%2fui/2.0.0")).status).toBe(404);
  });
});

describe("tarball", () => {
  const path = "/@acme/ui/-/ui-1.0.0.tgz";

  it("GET returns the body and headers", async () => {
    await seed(deps);
    const res = await app.send("GET", path);
    expect(res.status).toBe(200);
    expect(await bodyText(res)).toBe(BODY);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
    expect(res.headers.get("content-length")).toBe("10");
    expect(res.headers.get("etag")).toMatch(/^("|W\/")/);
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
  });

  it("HEAD returns Content-Length with no body", async () => {
    await seed(deps);
    const res = await app.send("HEAD", path);
    expect(res.status).toBe(200);
    expect(await bodyText(res)).toBe("");
    expect(res.headers.get("content-length")).toBe("10");
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("etag")).not.toBeNull();
  });

  it("the %2f form of the name path is the same", async () => {
    await seed(deps);
    expect((await app.send("GET", "/@acme%2fui/-/ui-1.0.0.tgz")).status).toBe(200);
  });

  it.each([
    ["bytes=0-3", "0123", "bytes 0-3/10"],
    ["bytes=4-", "456789", "bytes 4-9/10"],
    ["bytes=-3", "789", "bytes 7-9/10"],
    ["bytes=4-100", "456789", "bytes 4-9/10"],
    ["bytes=0-0", "0", "bytes 0-0/10"],
    ["BYTES=0-3", "0123", "bytes 0-3/10"],
  ])("Range %s is 206", async (range, body, contentRange) => {
    await seed(deps);
    const res = await app.send("GET", path, { headers: { range } });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(contentRange);
    expect(res.headers.get("content-length")).toBe(String(body.length));
    expect(await bodyText(res)).toBe(body);
  });

  it.each([`bytes=0-${"9".repeat(30)}`, `bytes=${"9".repeat(400)}-`, `bytes=-${"9".repeat(30)}`])(
    "a Range past the safe integer is ignored and the whole body is 200",
    async (range) => {
      await seed(deps);
      const res = await app.send("GET", path, { headers: { range } });
      expect(res.status).toBe(200);
      expect(await bodyText(res)).toBe(BODY);
    },
  );

  it("304 and HEAD cancel the body stream they opened", async () => {
    await seed(deps);
    const spy = observeCancels(deps);
    const spied = createTestApp({ principal: principal("read"), deps: spy.deps });
    const etag = (await spied.send("GET", path)).headers.get("etag") as string;
    spy.reset();
    expect((await spied.send("GET", path, { headers: { "if-none-match": etag } })).status).toBe(304);
    expect(spy.cancelled()).toBe(1);
    expect((await spied.send("HEAD", path)).status).toBe(200);
    expect(spy.cancelled()).toBe(2);
  });

  it.each(["bytes=0-1,4-5", "bytes=abc", "items=0-3", "bytes=5-2", "bytes=-", "garbage"])(
    "a bad or unsupported Range (%s) is ignored and the whole body is 200",
    async (range) => {
      await seed(deps);
      const res = await app.send("GET", path, { headers: { range } });
      expect(res.status).toBe(200);
      expect(await bodyText(res)).toBe(BODY);
    },
  );

  it("with If-Range, Range is ignored and the whole body is 200", async () => {
    await seed(deps);
    const res = await app.send("GET", path, { headers: { range: "bytes=0-3", "if-range": '"x"' } });
    expect(res.status).toBe(200);
    expect(await bodyText(res)).toBe(BODY);
  });

  it("Range is not applied to HEAD", async () => {
    await seed(deps);
    const res = await app.send("HEAD", path, { headers: { range: "bytes=0-3" } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe("10");
  });

  it.each(["bytes=10-", "bytes=20-30", "bytes=-0"])(
    "an unsatisfiable Range (%s) is 416 and Content-Range: bytes */size",
    async (range) => {
      await seed(deps);
      const res = await app.send("GET", path, { headers: { range } });
      expect(res.status).toBe(416);
      expect(res.headers.get("content-range")).toBe("bytes */10");
      expect(res.headers.get("accept-ranges")).toBe("bytes");
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(await res.json()).toEqual({ error: "range not satisfiable" });
    },
  );

  it("a matching If-None-Match is 304 even for an unsatisfiable Range, and cancels the opened body", async () => {
    await seed(deps);
    const spy = observeCancels(deps);
    const spied = createTestApp({ principal: principal("read"), deps: spy.deps });
    const etag = (await spied.send("GET", path)).headers.get("etag") as string;
    spy.reset();
    const res = await spied.send("GET", path, { headers: { range: "bytes=10-", "if-none-match": etag } });
    expect(res.status).toBe(304);
    expect(res.headers.get("etag")).toBe(etag);
    expect(spy.cancelled()).toBe(1);
  });

  it("the 416 path for an unsatisfiable Range also cancels the opened body", async () => {
    await seed(deps);
    const spy = observeCancels(deps);
    const spied = createTestApp({ principal: principal("read"), deps: spy.deps });
    const res = await spied.send("GET", path, { headers: { range: "bytes=-0", "if-none-match": '"other"' } });
    expect(res.status).toBe(416);
    expect(spy.cancelled()).toBe(1);
  });

  it("a matching If-None-Match is 304 and takes priority over Range", async () => {
    await seed(deps);
    const etag = (await app.send("GET", path)).headers.get("etag") as string;
    for (const header of [etag, `"x", ${etag}`, "*", etag.replace(/^W\//, "")]) {
      const res = await app.send("GET", path, { headers: { "if-none-match": header, range: "bytes=0-3" } });
      expect(res.status, header).toBe(304);
      expect(await bodyText(res)).toBe("");
      expect(res.headers.get("etag")).toBe(etag);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
    }
    expect((await app.send("GET", path, { headers: { "if-none-match": '"different"' } })).status).toBe(200);
  });

  it("a filename in another package's name form is 404", async () => {
    await seed(deps);
    for (const p of ["/@acme/ui/-/other-1.0.0.tgz", "/@acme/ui/-/ui-1.0.0.zip", "/@acme/ui/-/ui-.tgz"]) {
      const res = await app.send("GET", p);
      expect(res.status, p).toBe(404);
      expect(await res.json()).toEqual({ error: "not found" });
    }
  });

  it("a missing version and a STAGING version are 404", async () => {
    await seed(deps, { version: "2.0.0", staging: true });
    expect((await app.send("GET", "/@acme/ui/-/ui-9.9.9.tgz")).status).toBe(404);
    expect((await app.send("GET", "/@acme/ui/-/ui-2.0.0.tgz")).status).toBe(404);
  });

  it("is 500 when metadata exists but the blob does not", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    await seed(deps, { skipBlob: true });
    const res = await app.send("GET", path);
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: "internal error" });
    expect(spy).toHaveBeenCalled();
  });

  it("requesting the packument's dist.tarball URL as-is returns the tarball", async () => {
    await seed(deps);
    const doc = (await (await app.send("GET", "/@acme%2fui")).json()) as {
      versions: Record<string, { dist: { tarball: string } }>;
    };
    const url = new URL(doc.versions["1.0.0"]?.dist.tarball as string);
    const res = await app.send("GET", url.pathname);
    expect(res.status).toBe(200);
    expect(await bodyText(res)).toBe(BODY);
  });
});

describe("subpath REGISTRY_URL", () => {
  // The harness pins REGISTRY_URL to empty (the request origin), so the route handlers are called directly.
  // If the harness gained a `registryUrl` (or env override) option, this could go through the full request path.
  const registryUrl = new URL("https://example.com/npm/");

  function context(method = "GET", headers: HeadersInit = {}): RequestContext {
    return {
      request: new Request("https://example.com/npm/x", { method, headers }),
      env,
      deps,
      principal: principal("read"),
      registryUrl,
    };
  }

  function name(raw: string): PackageName {
    const parsed = parsePackageName(raw, "read");
    if (!parsed.ok) {
      throw new Error(`invalid fixture name: ${raw}`);
    }
    return parsed.value;
  }

  type Doc = { dist: { tarball: string } };

  it.each([
    ["@acme/ui", "1.0.0", "https://example.com/npm/@acme/ui/-/ui-1.0.0.tgz"],
    ["left-pad", "1.0.0", "https://example.com/npm/left-pad/-/left-pad-1.0.0.tgz"],
  ])(
    "%s's dist.tarball preserves the subpath (full, abbreviated, and version manifest)",
    async (raw, version, expected) => {
      await seed(deps, { name: raw, version });
      const pkg = name(raw);
      const full = (await (await packument(context(), pkg)).json()) as { versions: Record<string, Doc> };
      expect(full.versions[version]?.dist.tarball).toBe(expected);
      const abbreviated = (await (await packument(context("GET", { accept: ABBREVIATED }), pkg)).json()) as {
        versions: Record<string, Doc>;
      };
      expect(abbreviated.versions[version]?.dist.tarball).toBe(expected);
      const manifest = (await (await versionManifest(context(), pkg, version)).json()) as Doc;
      expect(manifest.dist.tarball).toBe(expected);
    },
  );
});

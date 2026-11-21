import { createMemoryPorts } from "@minpm/protocol-tests/memory";
import { type PackageName, parsePackageName, publish, RegistryError, STAGING_LEASE_MS } from "@minpm/registry-core";
import { describe, expect, it } from "vitest";
import { FaultyBlobStore, FaultyMetadataStore } from "./fault-ports.ts";
import { buildPublishBody, buildTarball, sha1Hex, sha512Integrity } from "./publish-fixture.ts";

const NAME = "@acme/ui";
const T0 = new Date("2026-01-01T00:00:00.000Z");

const parsed = parsePackageName(NAME, "publish");
if (!parsed.ok) {
  throw new Error(`fixture name is invalid: ${parsed.errors.join(", ")}`);
}
const pkg: PackageName = parsed.value;

/** Fresh ports and clock per test. The clock moves only via `advance()`. */
function setup() {
  const ports = createMemoryPorts();
  const blobs = new FaultyBlobStore(ports.blobs);
  const metadata = new FaultyMetadataStore(ports.metadata);
  let current = T0.getTime();
  const deps = { blobs, metadata, now: () => new Date(current) };
  return {
    deps,
    blobs,
    metadata,
    /** Blob keys actually stored (does not go through the wrapper) */
    storedKeys: () => ports.blobs.keys(),
    advance: (ms: number) => {
      current += ms;
    },
  };
}

async function request(version: string, content = "{}") {
  const tarball = await buildTarball([{ path: "package/package.json", content }]);
  const body = await buildPublishBody({ name: NAME, version, tarball });
  return { tarball, input: { pkg, body } };
}

/** Returns the rejected error. Fails the test if the promise fulfills. */
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error("publish was expected to reject");
    },
    (error: unknown) => error,
  );
}

/** Status code of a RegistryError. -1 for any other error. */
function statusOf(error: unknown): number {
  return error instanceof RegistryError ? error.status : -1;
}

/** AVAILABLE versions from a lookup */
async function availableVersions(env: ReturnType<typeof setup>): Promise<string[]> {
  const found = await env.deps.metadata.resolvePackage(NAME);
  return found ? found.versions.map((v) => v.version) : [];
}

/** Publish-transaction failures and recovery (§5.2, §10.2, NFR-02). */
describe("publish concurrency", () => {
  it("100 concurrent publishes of the same package@version produce exactly one AVAILABLE (INV-1)", async () => {
    const env = setup();
    const { input } = await request("1.0.0");

    const results = await Promise.allSettled(Array.from({ length: 100 }, () => publish(env.deps, input)));

    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const rejected = results.filter((r) => r.status === "rejected");
    expect(rejected).toHaveLength(99);
    for (const r of rejected) {
      expect(r.reason).toBeInstanceOf(RegistryError);
      expect(statusOf(r.reason)).toBe(409);
    }
    const found = await env.deps.metadata.resolvePackage(NAME);
    expect(found?.versions).toHaveLength(1);
    expect(found?.distTags).toEqual({ latest: "1.0.0" });
    expect(env.storedKeys()).toHaveLength(1);
  });

  it("100 concurrent publishes of different tarballs still yield one AVAILABLE and one blob, the winner's (INV-1)", async () => {
    const env = setup();
    const requests = await Promise.all(Array.from({ length: 100 }, (_, i) => request("1.0.0", `{"i":${i}}`)));

    const results = await Promise.allSettled(requests.map((r) => publish(env.deps, r.input)));

    const winners = results.flatMap((r, i) => (r.status === "fulfilled" ? [i] : []));
    expect(winners).toHaveLength(1);
    for (const r of results) {
      if (r.status === "rejected") {
        expect(statusOf(r.reason)).toBe(409);
      }
    }
    const winner = requests[winners[0] as number];
    const integrity = await sha512Integrity(winner?.tarball as Uint8Array);
    const found = await env.deps.metadata.resolvePackage(NAME);
    expect(found?.versions).toHaveLength(1);
    expect(found?.versions[0]?.blob.integrity).toBe(integrity);
    expect(env.storedKeys()).toEqual([found?.versions[0]?.blob.key]);
  });
});

describe("failure points (§5.2)", () => {
  it("validation or reservation failure → 4xx/409, no R2 write", async () => {
    const env = setup();

    // Validation failure: tarball path escape, name mismatch
    const escaping = await buildTarball([{ path: "package/../evil.js", content: "x" }]);
    const escapeBody = await buildPublishBody({ name: NAME, version: "1.0.0", tarball: escaping });
    const mismatchBody = await buildPublishBody({ name: "@acme/other", version: "1.0.0" });
    for (const body of [escapeBody, mismatchBody]) {
      const error = await rejection(publish(env.deps, { pkg, body }));
      expect(statusOf(error)).toBe(400);
    }
    expect(env.blobs.plan.count("putIfAbsent")).toBe(0);
    expect(env.metadata.plan.count("reserveVersion")).toBe(0);
    expect(env.storedKeys()).toEqual([]);
    expect(await env.deps.metadata.resolvePackage(NAME)).toBeNull();

    // Reservation failure 1: already AVAILABLE
    const first = await request("1.0.0", '{"n":1}');
    await publish(env.deps, first.input);
    expect(env.blobs.plan.count("putIfAbsent")).toBe(1);
    const again = await request("1.0.0", '{"n":2}');
    expect(statusOf(await rejection(publish(env.deps, again.input)))).toBe(409);
    expect(env.blobs.plan.count("putIfAbsent")).toBe(1);

    // Reservation failure 2: STAGING with a valid lease (row left by an R2 write failure)
    env.blobs.plan.failWith("putIfAbsent", new Error("r2 down"));
    const staging = await request("2.0.0");
    await rejection(publish(env.deps, staging.input));
    expect(env.blobs.plan.count("putIfAbsent")).toBe(2);
    expect(statusOf(await rejection(publish(env.deps, staging.input)))).toBe(409);
    expect(env.blobs.plan.count("putIfAbsent")).toBe(2);
  });

  it("R2 write failure → 5xx; after lease expiry a republish takes over the STAGING row (FAILED transition is M3 reconcile)", async () => {
    const env = setup();
    const injected = new Error("r2 write failed");
    env.blobs.plan.failWith("putIfAbsent", injected);
    const { tarball, input } = await request("1.0.0");

    // 5xx: the injected error itself, not a RegistryError
    const error = await rejection(publish(env.deps, input));
    expect(error).toBe(injected);
    expect(error).not.toBeInstanceOf(RegistryError);

    // Not exposed, and no blob (INV-2, INV-3)
    expect(await env.deps.metadata.resolveVersion(NAME, "1.0.0")).toBeNull();
    expect(await env.deps.metadata.resolvePackage(NAME)).toBeNull();
    expect(env.storedKeys()).toEqual([]);

    // While the lease holds, republishing the same version is 409
    expect(statusOf(await rejection(publish(env.deps, input)))).toBe(409);
    env.advance(STAGING_LEASE_MS - 1);
    expect(statusOf(await rejection(publish(env.deps, input)))).toBe(409);

    // After lease expiry a new publish takes over the row and succeeds
    env.advance(1);
    await expect(publish(env.deps, input)).resolves.toMatchObject({ version: "1.0.0" });
    expect(await availableVersions(env)).toEqual(["1.0.0"]);
    const record = await env.deps.metadata.resolveVersion(NAME, "1.0.0");
    expect(record?.blob.integrity).toBe(await sha512Integrity(tarball));
    expect(env.storedKeys()).toHaveLength(1);
  });

  it("D1 commit failure after R2 completes → 5xx; not exposed, and a republish takes over after lease expiry (reconcile is M3)", async () => {
    const env = setup();
    const injected = new Error("d1 commit failed");
    env.metadata.failBefore("commitVersion", injected);
    const { tarball, input } = await request("1.0.0");

    const error = await rejection(publish(env.deps, input));
    expect(error).toBe(injected);
    expect(error).not.toBeInstanceOf(RegistryError);

    // The blob is stored but the version is not exposed (INV-2, INV-3)
    expect(env.storedKeys()).toHaveLength(1);
    expect(await env.deps.metadata.resolveVersion(NAME, "1.0.0")).toBeNull();
    expect(await env.deps.metadata.resolvePackage(NAME)).toBeNull();

    // While the lease holds, republish is 409. The blob is not written again.
    expect(statusOf(await rejection(publish(env.deps, input)))).toBe(409);
    expect(env.blobs.plan.count("putIfAbsent")).toBe(1);

    // After lease expiry republish succeeds. The blob is reused via the exists path.
    env.advance(STAGING_LEASE_MS);
    await expect(publish(env.deps, input)).resolves.toMatchObject({ version: "1.0.0" });
    expect(env.blobs.plan.count("putIfAbsent")).toBe(2);
    expect(env.storedKeys()).toHaveLength(1);
    expect(await availableVersions(env)).toEqual(["1.0.0"]);
    expect((await env.deps.metadata.resolveVersion(NAME, "1.0.0"))?.blob.integrity).toBe(
      await sha512Integrity(tarball),
    );
  });

  it("republishing the same version → 409, original version unchanged", async () => {
    const env = setup();
    const first = await request("1.0.0", '{"a":1}');
    await publish(env.deps, first.input);
    const before = await env.deps.metadata.resolveVersion(NAME, "1.0.0");
    const tagsBefore = (await env.deps.metadata.resolvePackage(NAME))?.distTags;
    env.advance(STAGING_LEASE_MS * 2);

    const second = await request("1.0.0", '{"a":2}');
    expect(statusOf(await rejection(publish(env.deps, second.input)))).toBe(409);

    const after = await env.deps.metadata.resolveVersion(NAME, "1.0.0");
    expect(after).toEqual(before);
    expect(after?.blob).toEqual({
      key: before?.blob.key,
      integrity: await sha512Integrity(first.tarball),
      shasum: await sha1Hex(first.tarball),
      sizeBytes: first.tarball.byteLength,
    });
    expect(after?.publishedAt).toEqual(before?.publishedAt);
    expect(env.storedKeys()).toEqual([before?.blob.key]);
    expect((await env.deps.metadata.resolvePackage(NAME))?.distTags).toEqual(tagsBefore);
  });

  it("response dropped after commit → visible on read, no overwrite", async () => {
    const env = setup();
    const injected = new Error("connection reset after commit");
    env.metadata.failAfter("commitVersion", injected);
    const first = await request("1.0.0", '{"a":1}');

    const error = await rejection(publish(env.deps, first.input));
    expect(error).toBe(injected);
    expect(error).not.toBeInstanceOf(RegistryError);

    // The commit landed, so a read shows AVAILABLE
    const before = await env.deps.metadata.resolveVersion(NAME, "1.0.0");
    expect(before?.blob.integrity).toBe(await sha512Integrity(first.tarball));
    expect(await availableVersions(env)).toEqual(["1.0.0"]);
    expect((await env.deps.metadata.resolvePackage(NAME))?.distTags).toEqual({ latest: "1.0.0" });

    // Retry of the same body → 409, values unchanged
    expect(statusOf(await rejection(publish(env.deps, first.input)))).toBe(409);
    expect(await env.deps.metadata.resolveVersion(NAME, "1.0.0")).toEqual(before);

    // After lease expiry, a retry with different content → 409, not overwritten
    env.advance(STAGING_LEASE_MS * 2);
    const other = await request("1.0.0", '{"a":2}');
    expect(statusOf(await rejection(publish(env.deps, other.input)))).toBe(409);
    expect(await env.deps.metadata.resolveVersion(NAME, "1.0.0")).toEqual(before);
    expect(env.storedKeys()).toEqual([before?.blob.key]);
  });
});

describe("reconcile", () => {
  it.todo("after R2 succeeds and the Worker stops, recover lease-expired STAGING");
  it.todo("do not delete a blob before the reference check (INV-6)");
});

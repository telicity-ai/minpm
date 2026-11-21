import { sha512Sri } from "@minpm/protocol-tests/memory";
import { describe, expect, it } from "vitest";
import { createMemoryAuthDeps, createMemoryDeps } from "../support.ts";

/**
 * Reference example for the usecase implementation session: the publish state machine (reserve → store → commit) closes with in-memory ports alone.
 * The publish implementation runs this sequence inside the usecase (§5.1).
 */
describe("in-memory ports", () => {
  it("reserve → putIfAbsent → commit → resolve", async () => {
    const deps = createMemoryDeps();
    const bytes = new TextEncoder().encode("tarball");
    const integrity = await sha512Sri(bytes);
    const key = "blobs/sha512/test.tgz";
    const now = new Date("2026-01-01T00:00:00.000Z");

    const reservation = await deps.metadata.reserveVersion({
      packageName: "@acme/ui",
      version: "1.0.0",
      visibility: "private",
      manifest: { name: "@acme/ui", version: "1.0.0" },
      blob: { key, integrity, shasum: "a".repeat(40), sizeBytes: bytes.byteLength },
      now,
      leaseMs: 1000,
    });
    await deps.blobs.putIfAbsent(key, bytes, { integrity, sizeBytes: bytes.byteLength });
    await deps.metadata.commitVersion({
      reservationId: reservation.reservationId,
      packageName: "@acme/ui",
      version: "1.0.0",
      distTags: ["latest"],
      now,
    });

    const pkg = await deps.metadata.resolvePackage("@acme/ui");
    expect(pkg?.distTags).toEqual({ latest: "1.0.0" });
    expect(await deps.blobs.head(key)).toMatchObject({ integrity });
  });

  it("auth port: finds a seeded token record by publicId", async () => {
    const deps = createMemoryAuthDeps();
    await deps.tokens.add({
      publicId: "abcdefghijklmnop",
      tokenHash: "0".repeat(64),
      label: "ci",
      subject: null,
      issuedVia: "cli",
      permission: "read",
      grants: null,
      createdAt: new Date(0),
      expiresAt: new Date(1000),
      revokedAt: null,
    });
    expect((await deps.tokens.findTokenByPublicId("abcdefghijklmnop"))?.permission).toBe("read");
  });
});

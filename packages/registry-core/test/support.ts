import { createMemoryPorts, type InMemoryAuthStore } from "@minpm/protocol-tests/memory";
import { type PackageName, parsePackageName } from "../src/domain/package-name.ts";
import type { AuthDeps, RegistryDeps } from "../src/usecases/deps.ts";

/** For test fixtures. The branded type cannot be built from a literal, so it goes through real validation. */
export function pkgName(raw: string): PackageName {
  const parsed = parsePackageName(raw, "read");
  if (!parsed.ok) {
    throw new Error(`invalid test fixture name: ${raw}`);
  }
  return parsed.value;
}

/** Storage ports for usecase tests. Assembled from the in-memory implementation, without real D1 or R2 adapters. */
export function createMemoryDeps(now: () => Date = () => new Date("2026-01-01T00:00:00.000Z")): RegistryDeps {
  const { blobs, metadata } = createMemoryPorts();
  return { blobs, metadata, now };
}

/** Ports for auth tests. Seed a token record with `tokens.add()`. */
export function createMemoryAuthDeps(pepper = "test-pepper"): AuthDeps & { tokens: InMemoryAuthStore } {
  return { tokens: createMemoryPorts().tokens, pepper };
}

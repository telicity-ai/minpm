import { env } from "cloudflare:workers";
import { createMemoryPorts, InMemoryAuthStore } from "@minpm/protocol-tests/memory";
import { type AuthDeps, generateToken, type Principal, type RegistryDeps } from "@minpm/registry-core";
import { createHandler } from "../../src/app.ts";
import { routes as realRoutes } from "../../src/routes/index.ts";
import { createApp, type RouteDef } from "../../src/routing/define.ts";
import { unusedAuthFlow } from "./auth-flow-fixture.ts";

const PEPPER = "test-pepper";
const DEFAULT_NOW = new Date("2026-01-01T00:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

interface AuthAppOptions {
  /** Omitted, the real route table. Pass a route you built to record handler reach. */
  routes?: readonly RouteDef[];
  /** Authentication clock. Fixed in expiry-boundary tests. */
  now?: Date;
  /** Replaces the store used for authentication (failure injection). Omitted, the in-memory store `issueToken()` uses. */
  tokens?: AuthDeps["tokens"];
}

interface IssueTokenOptions {
  permission: "read" | "publish" | "admin";
  /** Scope-level restriction. Omitted, no restriction. */
  packageScopes?: string[];
  label?: string | null;
  expiresAt?: Date;
  revokedAt?: Date | null;
}

/**
 * An app that goes through real authentication (`authenticate`) and the permission gate. Only the token store is in-memory.
 * Records `makeAuth` and `makeContext` calls to check the INV-4 order (package-data adapters are not built before authentication).
 */
export function createAuthApp(options: AuthAppOptions = {}) {
  const now = options.now ?? DEFAULT_NOW;
  const store = new InMemoryAuthStore();
  const ports = createMemoryPorts();
  const deps: RegistryDeps = { blobs: ports.blobs, metadata: ports.metadata };
  const contexts: (Principal | null)[] = [];
  const authCalls = { count: 0 };

  const handleRequest = createHandler(
    createApp(
      options.routes ?? realRoutes,
      (): AuthDeps => {
        authCalls.count += 1;
        return { tokens: options.tokens ?? store, pepper: PEPPER, now: () => now };
      },
      (bindings, request, principal) => {
        contexts.push(principal);
        return {
          request,
          env: bindings.env,
          deps,
          principal,
          registryUrl: bindings.registryUrl,
        };
      },
      unusedAuthFlow,
    ),
  );
  const testEnv: Env = { ...env, REGISTRY_URL: "" };

  return {
    now,
    store,
    contexts,
    authCalls,
    async issueToken(input: IssueTokenOptions) {
      const { token, publicId, tokenHash } = await generateToken(PEPPER);
      const record = {
        publicId,
        tokenHash,
        label: input.label === undefined ? "ci" : input.label,
        subject: "test",
        issuedVia: "cli" as const,
        permission: input.permission,
        grants: input.packageScopes ? { scopes: input.packageScopes, packages: [] } : null,
        createdAt: now,
        expiresAt: input.expiresAt ?? new Date(now.getTime() + 30 * DAY_MS),
        revokedAt: input.revokedAt ?? null,
      };
      await store.add(record);
      return { token, publicId, record };
    },
    send(
      method: string,
      path: string,
      init: { token?: string; headers?: Record<string, string>; body?: BodyInit } = {},
    ): Promise<Response> {
      const headers = new Headers(init.headers);
      if (init.token !== undefined) {
        headers.set("authorization", `Bearer ${init.token}`);
      }
      return handleRequest(
        new Request(`https://registry.test${path}`, { method, headers, ...(init.body ? { body: init.body } : {}) }),
        testEnv,
      );
    },
  };
}

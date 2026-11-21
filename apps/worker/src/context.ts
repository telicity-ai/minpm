import type { AuthDeps, GitHubOidcClaims, PackageName, Principal, RegistryDeps } from "@minpm/registry-core";

export interface RequestContext {
  request: Request;
  env: Env;
  /** Created only after authentication succeeds (INV-4). */
  deps: RegistryDeps;
  /** Authenticated caller. Null on `permission: null` (public) routes. */
  principal: Principal | null;
  /** Base for public URLs such as dist.tarball. REGISTRY_URL, or the request origin. pathname always ends with `/`. */
  registryUrl: URL;
}

/** Person signed in by Cloudflare Access whose JWT signature the Worker verified (ADR-06 §1). */
export interface AccessIdentity {
  email: string;
}

/**
 * Value received by handlers of `auth: "flow"` routes (ADR-06 §6).
 * Only the auth-state port (`AuthDeps`) is present. There is no package-data port (`RegistryDeps`) or bindings (`env`),
 * so this handler cannot reach R2 or the D1 package tables (the boundary of the INV-4 exception).
 */
export interface FlowContext {
  request: Request;
  auth: AuthDeps;
  registryUrl: URL;
}

/** Value received by handlers of `auth: "access"` routes. Created only after the gate verifies the Access JWT. */
export interface AccessContext extends FlowContext {
  identity: AccessIdentity;
}

/**
 * Value received by handlers of `auth: "oidc"` routes (CI OIDC exchange, ADR-07).
 * Created only after the gate verifies the package name and the OIDC JWT signature, `iss`, `aud`, and `exp`.
 */
export interface OidcContext extends FlowContext {
  pkg: PackageName;
  claims: GitHubOidcClaims;
}

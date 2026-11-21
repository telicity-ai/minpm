import { createRemoteJWKSet, type JWTVerifyGetKey, jwtVerify } from "jose";
import type { AccessIdentity } from "./context.ts";

/**
 * Verifies the Cloudflare Access JWT (`Cf-Access-Jwt-Assertion`) directly (ADR-06 §1).
 * The header's presence is not trusted. Requests that arrive on addresses Access does not front, such as workers.dev and preview URLs, are rejected here too.
 *
 * - Signature: the team's JWKS (`https://<team>/cdn-cgi/access/certs`), RS256 only
 * - `iss`: `https://<team>`, `aud`: the application AUD tag, `exp` and `nbf`
 * - `email` is required. A non-human service token (no email) cannot self-issue.
 *
 * Missing or malformed config rejects every request (fail-closed). The JWT and error details are not logged.
 */
export type AccessVerifier = (request: Request) => Promise<AccessIdentity | null>;

export interface AccessConfig {
  /** `<team>.cloudflareaccess.com` */
  teamDomain: string;
  /** AUD tag of the Access application */
  audience: string;
}

const TEAM_DOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/;
const AUDIENCE = /^[0-9a-f]{64}$/;
const MAX_EMAIL_LENGTH = 254;
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control characters is the point.
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** Reuses per-team JWKS inside the isolate. jose caches keys and refetches when it sees an unknown kid. */
const remoteKeys = new Map<string, JWTVerifyGetKey>();

/** Whether the config values are usable. Otherwise null. */
export function accessConfigOf(env: { ACCESS_TEAM_DOMAIN?: string; ACCESS_AUD?: string }): AccessConfig | null {
  const teamDomain = (env.ACCESS_TEAM_DOMAIN ?? "").trim().toLowerCase();
  const audience = (env.ACCESS_AUD ?? "").trim().toLowerCase();
  if (!TEAM_DOMAIN.test(teamDomain) || !AUDIENCE.test(audience)) {
    return null;
  }
  return { teamDomain, audience };
}

/** Pass `keys` only in tests that inject a local JWKS. Omitted, the team's remote JWKS is used. */
export function createAccessVerifier(config: AccessConfig | null, keys?: JWTVerifyGetKey): AccessVerifier {
  if (config === null) {
    return async () => null;
  }
  const issuer = `https://${config.teamDomain}`;
  const getKey = keys ?? remoteKeysFor(issuer);
  return async (request) => {
    const assertion = request.headers.get("cf-access-jwt-assertion");
    if (assertion === null || assertion === "") {
      return null;
    }
    try {
      const { payload } = await jwtVerify(assertion, getKey, {
        issuer,
        audience: config.audience,
        algorithms: ["RS256"],
        requiredClaims: ["exp", "email"],
      });
      const email = payload.email;
      if (typeof email !== "string" || email === "" || email.length > MAX_EMAIL_LENGTH || CONTROL_CHARS.test(email)) {
        return null;
      }
      return { email };
    } catch {
      // Signature and claim errors, and JWKS fetch failures, are all rejected. The cause is not distinguished in the response or logs.
      return null;
    }
  };
}

function remoteKeysFor(issuer: string): JWTVerifyGetKey {
  let keys = remoteKeys.get(issuer);
  if (keys === undefined) {
    keys = createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
    remoteKeys.set(issuer, keys);
  }
  return keys;
}

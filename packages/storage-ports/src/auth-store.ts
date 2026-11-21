/**
 * Auth-state contract (ADR-06 §2, §6, ADR-07). Covers token lookup and issue, the one-time code for `minpm login`, and CI OIDC trust policy plus `jti`.
 * Does not touch package data (BlobStore, MetadataStore) (INV-4). Bearer auth and auth endpoints receive only this port.
 *
 * The operator CLI (`minpm token ...`) writes D1 directly and does not go through this port (`@minpm/metadata-d1/token-sql`).
 * This contract is verified by `authStoreContract` in `@minpm/protocol-tests/contract`.
 */
export interface AuthStore {
  /** Looks up by public id in one query (§6.1 "prefix lookup"). Null if missing. The caller decides expiry and revocation. */
  findTokenByPublicId(publicId: string): Promise<TokenRecord | null>;

  /** Records a new token. Throws if `publicId` already exists (does not overwrite). */
  insertToken(record: TokenRecord): Promise<void>;

  /**
   * Records a one-time code. Throws if `codeHash` already exists.
   * An implementation may also delete codes already expired at `record.createdAt` (cleanup).
   */
  saveAuthCode(record: AuthCodeRecord): Promise<void>;

  /**
   * Takes a code and deletes it. Concurrent takes of the same code yield the record to only one caller (single use).
   * Null if missing or already taken. The caller decides expiry.
   */
  takeAuthCode(codeHash: string): Promise<AuthCodeRecord | null>;

  /** Returns every trust policy for this package (ADR-07 §4). Empty array if none. The operator CLI (`minpm trust ...`) writes D1 directly. */
  findTrustedPublishers(packageName: string): Promise<TrustedPublisherRecord[]>;

  /**
   * Marks an OIDC JWT `(issuer, jti)` as used once (ADR-07 §6). Records and returns true the first time, false if already present.
   * Concurrent calls with the same value yield true to only one caller. An implementation may also delete records expired at `usedAt` (cleanup).
   */
  useOidcJti(record: OidcJtiRecord): Promise<boolean>;

  /** Deletes tokens with `issued_via` `oidc` that expired before `expiresBefore` (ADR-07 §9). Returns the number deleted. */
  purgeExpiredOidcTokens(expiresBefore: Date): Promise<number>;
}

export type TokenPermission = "read" | "publish" | "admin";

/** How the token was issued (ADR-06 §4). `web` is `minpm login` after the browser approval screen. */
export type TokenIssuedVia = "cli" | "web" | "device" | "oidc";

export interface TokenRecord {
  /** Public id from the token plaintext `minpm_<publicId>_<secret>`. Logs keep only this. */
  publicId: string;
  /** Hex of `HMAC-SHA256(TOKEN_PEPPER, secret)`. Plaintext is not stored (§6.1). */
  tokenHash: string;
  label: string | null;
  /** Issuer subject (Access email, OIDC sub, or CLI operator label). */
  subject: string | null;
  issuedVia: TokenIssuedVia;
  permission: TokenPermission;
  /**
   * Packages this token may access (ADR-07 §5). Null means unrestricted (D1 `package_access = 'all'`).
   * A value allows only what is in those lists. Both lists empty allows no packages.
   */
  grants: TokenGrants | null;
  createdAt: Date;
  /** Every token expires (ADR-06 §4). */
  expiresAt: Date;
  revokedAt: Date | null;
}

/** One-time code for `minpm login` (loopback + PKCE) (ADR-06 §3). Does not hold the code plaintext. */
export interface AuthCodeRecord {
  /** SHA-256 hex of the code plaintext. The lookup key. */
  codeHash: string;
  /** base64url(SHA-256(code_verifier)). */
  codeChallenge: string;
  /** `redirect_uri` at approval time. The exchange request must send the same value. */
  redirectUri: string;
  /** Approver (Access email). Subject of the token to issue. */
  subject: string;
  /** Permission of the token to issue. Self-issue is `read` (ADR-06 §5). */
  permission: TokenPermission;
  createdAt: Date;
  expiresAt: Date;
}

/** Packages a token may access. Implementations return each list sorted and deduplicated. */
export interface TokenGrants {
  /** Form `@acme`. Allows every package in this scope. */
  scopes: string[];
  /** Full name of the form `@acme/ui`. Allows that one package. */
  packages: string[];
}

/** CI provider a trust policy may name (ADR-07 §3). */
export type TrustedPublisherProvider = "github";

/**
 * Trust policy for a CI OIDC exchange (ADR-07 §4). Same shape as an npmjs.com trusted publisher.
 * Every value is compared exactly, case-sensitively.
 */
export interface TrustedPublisherRecord {
  id: number;
  /** Full name of the form `@acme/ui` */
  packageName: string;
  provider: TrustedPublisherProvider;
  /** GitHub organization or user */
  owner: string;
  /** Repository name without the owner */
  repository: string;
  /** Workflow file name under `.github/workflows/` (`release.yml`) */
  workflow: string;
  /** Null means the environment is not checked. */
  environment: string | null;
  createdAt: Date;
}

/** `jti` of the OIDC JWT used in an exchange (ADR-07 §6). Does not hold the JWT plaintext. */
export interface OidcJtiRecord {
  issuer: string;
  jti: string;
  /** JWT `exp`. The record may be deleted after this time (that JWT is already expired and cannot be exchanged). */
  expiresAt: Date;
  usedAt: Date;
}

import type {
  AuthCodeRecord,
  AuthStore,
  OidcJtiRecord,
  TokenGrants,
  TokenIssuedVia,
  TokenPermission,
  TokenRecord,
  TrustedPublisherProvider,
  TrustedPublisherRecord,
} from "@minpm/storage-ports";

const ISSUED_VIA: readonly string[] = ["cli", "web", "device", "oidc"] satisfies TokenIssuedVia[];
const PERMISSIONS: readonly string[] = ["read", "publish", "admin"] satisfies TokenPermission[];
const PROVIDERS: readonly string[] = ["github"] satisfies TrustedPublisherProvider[];

interface TokenRow {
  public_id: string;
  token_hash: string;
  label: string | null;
  subject: string | null;
  issued_via: string;
  permission: string;
  package_access: string;
  /** Shape `[["scope","@acme"],["package","@acme/ui"]]`. Built in SQL so token_grants is read in one round trip. */
  grants_json: string;
  expires_at: number;
  revoked_at: number | null;
  created_at: number;
}

interface AuthCodeRow {
  code_hash: string;
  code_challenge: string;
  redirect_uri: string;
  subject: string;
  permission: string;
  expires_at: number;
  created_at: number;
}

interface TrustedPublisherRow {
  id: number;
  package_name: string;
  provider: string;
  owner: string;
  repository: string;
  workflow: string;
  environment: string | null;
  created_at: number;
}

const TOKEN_COLUMNS =
  "t.public_id, t.token_hash, t.label, t.subject, t.issued_via, t.permission, t.package_access, t.expires_at, t.revoked_at, t.created_at";
const GRANTS_JSON =
  "(SELECT json_group_array(json_array(g.kind, g.value)) FROM token_grants AS g WHERE g.token_id = t.id) AS grants_json";

/**
 * D1 AuthStore (ADR-06, ADR-07). Reads and writes only `tokens`, `token_grants`, `auth_codes`, `trusted_publishers`, and `oidc_jtis`.
 * Does not touch package tables (INV-4).
 *
 * Does not filter expiry or revocation (the caller decides). A corrupt stored value throws instead of returning null (fail-closed
 * on the auth side). Error messages include public_id only, never token_hash.
 */
export class D1AuthStore implements AuthStore {
  readonly #db: D1Database;

  constructor(db: D1Database) {
    this.#db = db;
  }

  async findTokenByPublicId(publicId: string): Promise<TokenRecord | null> {
    const row = await this.#db
      .prepare(`SELECT ${TOKEN_COLUMNS}, ${GRANTS_JSON} FROM tokens AS t WHERE t.public_id = ?1`)
      .bind(publicId)
      .first<TokenRow>();
    return row === null ? null : toRecord(row);
  }

  async insertToken(record: TokenRecord): Promise<void> {
    // Writes the token and grants in one batch (transaction). The public_id UNIQUE constraint rejects duplicates (throws, does not overwrite).
    const insertGrant = this.#db.prepare(
      "INSERT OR IGNORE INTO token_grants (token_id, kind, value) SELECT id, ?2, ?3 FROM tokens WHERE public_id = ?1",
    );
    await this.#db.batch([
      this.#db
        .prepare(
          "INSERT INTO tokens (public_id, token_hash, label, subject, issued_via, permission, package_access, expires_at, revoked_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
        )
        .bind(
          record.publicId,
          record.tokenHash,
          record.label,
          record.subject,
          record.issuedVia,
          record.permission,
          record.grants === null ? "all" : "listed",
          record.expiresAt.getTime(),
          record.revokedAt?.getTime() ?? null,
          record.createdAt.getTime(),
        ),
      ...(record.grants?.scopes ?? []).map((value) => insertGrant.bind(record.publicId, "scope", value)),
      ...(record.grants?.packages ?? []).map((value) => insertGrant.bind(record.publicId, "package", value)),
    ]);
  }

  async saveAuthCode(record: AuthCodeRecord): Promise<void> {
    // Purges expired codes in the same batch. The batch is one transaction, so a failed INSERT rolls the purge back too.
    await this.#db.batch([
      this.#db.prepare("DELETE FROM auth_codes WHERE expires_at <= ?1").bind(record.createdAt.getTime()),
      this.#db
        .prepare(
          "INSERT INTO auth_codes (code_hash, code_challenge, redirect_uri, subject, permission, expires_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        )
        .bind(
          record.codeHash,
          record.codeChallenge,
          record.redirectUri,
          record.subject,
          record.permission,
          record.expiresAt.getTime(),
          record.createdAt.getTime(),
        ),
    ]);
  }

  async takeAuthCode(codeHash: string): Promise<AuthCodeRecord | null> {
    // One DELETE ... RETURNING statement, so concurrent takes of the same code yield the row to only one caller.
    const row = await this.#db
      .prepare(
        "DELETE FROM auth_codes WHERE code_hash = ?1 RETURNING code_hash, code_challenge, redirect_uri, subject, permission, expires_at, created_at",
      )
      .bind(codeHash)
      .first<AuthCodeRow>();
    return row === null ? null : toAuthCode(row);
  }

  async findTrustedPublishers(packageName: string): Promise<TrustedPublisherRecord[]> {
    const { results } = await this.#db
      .prepare(
        "SELECT id, package_name, provider, owner, repository, workflow, environment, created_at FROM trusted_publishers WHERE package_name = ?1 ORDER BY id",
      )
      .bind(packageName)
      .all<TrustedPublisherRow>();
    return results.map(toTrustedPublisher);
  }

  async useOidcJti(record: OidcJtiRecord): Promise<boolean> {
    // Purges expired jtis in the same batch. The (issuer, jti) PRIMARY KEY blocks a second record.
    const [, inserted] = await this.#db.batch([
      this.#db.prepare("DELETE FROM oidc_jtis WHERE expires_at <= ?1").bind(record.usedAt.getTime()),
      this.#db
        .prepare(
          "INSERT INTO oidc_jtis (issuer, jti, expires_at, used_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT (issuer, jti) DO NOTHING",
        )
        .bind(record.issuer, record.jti, record.expiresAt.getTime(), record.usedAt.getTime()),
    ]);
    return inserted?.meta.changes === 1;
  }

  async purgeExpiredOidcTokens(expiresBefore: Date): Promise<number> {
    // token_grants is removed with it via ON DELETE CASCADE.
    const result = await this.#db
      .prepare("DELETE FROM tokens WHERE issued_via = 'oidc' AND expires_at <= ?1")
      .bind(expiresBefore.getTime())
      .run();
    return result.meta.changes;
  }
}

function toAuthCode(row: AuthCodeRow): AuthCodeRecord {
  // Do not put code_hash in the error message.
  const bad = (why: string) => new Error(`corrupt auth code row: ${why}`);
  if (!PERMISSIONS.includes(row.permission)) throw bad("permission");
  return {
    codeHash: row.code_hash,
    codeChallenge: row.code_challenge,
    redirectUri: row.redirect_uri,
    subject: row.subject,
    permission: row.permission as TokenPermission,
    createdAt: toDate(row.created_at, "created_at", bad),
    expiresAt: toDate(row.expires_at, "expires_at", bad),
  };
}

function toRecord(row: TokenRow): TokenRecord {
  const bad = (why: string) => new Error(`corrupt token row ${row.public_id}: ${why}`);

  if (!ISSUED_VIA.includes(row.issued_via)) throw bad("issued_via");
  if (!PERMISSIONS.includes(row.permission)) throw bad("permission");
  let grants: TokenGrants | null;
  if (row.package_access === "all") {
    grants = null;
  } else if (row.package_access === "listed") {
    grants = parseGrants(row.grants_json, bad);
  } else {
    throw bad("package_access");
  }

  return {
    publicId: row.public_id,
    tokenHash: row.token_hash,
    label: row.label,
    subject: row.subject,
    issuedVia: row.issued_via as TokenIssuedVia,
    permission: row.permission as TokenPermission,
    grants,
    createdAt: toDate(row.created_at, "created_at", bad),
    expiresAt: toDate(row.expires_at, "expires_at", bad),
    revokedAt: row.revoked_at === null ? null : toDate(row.revoked_at, "revoked_at", bad),
  };
}

/** Reads `json_group_array(json_array(kind, value))`. An unknown kind is a corrupt row, not a wider grant. */
function parseGrants(json: unknown, bad: (why: string) => Error): TokenGrants {
  let parsed: unknown;
  try {
    parsed = typeof json === "string" ? JSON.parse(json) : undefined;
  } catch {
    throw bad("grants");
  }
  if (!Array.isArray(parsed)) throw bad("grants");
  const scopes = new Set<string>();
  const packages = new Set<string>();
  for (const entry of parsed) {
    if (!Array.isArray(entry) || entry.length !== 2 || typeof entry[1] !== "string") throw bad("grants");
    if (entry[0] === "scope") scopes.add(entry[1]);
    else if (entry[0] === "package") packages.add(entry[1]);
    else throw bad("grants");
  }
  return { scopes: [...scopes].sort(), packages: [...packages].sort() };
}

function toTrustedPublisher(row: TrustedPublisherRow): TrustedPublisherRecord {
  const bad = (why: string) => new Error(`corrupt trusted publisher row ${row.id}: ${why}`);
  if (!PROVIDERS.includes(row.provider)) throw bad("provider");
  return {
    id: row.id,
    packageName: row.package_name,
    provider: row.provider as TrustedPublisherProvider,
    owner: row.owner,
    repository: row.repository,
    workflow: row.workflow,
    environment: row.environment,
    createdAt: toDate(row.created_at, "created_at", bad),
  };
}

function toDate(ms: unknown, column: string, bad: (why: string) => Error): Date {
  if (typeof ms !== "number" || !Number.isSafeInteger(ms)) throw bad(column);
  const date = new Date(ms);
  // Outside the Date range (±8.64e15) this is an Invalid Date. Expiry comparisons become NaN and fail open, so treat it as a corrupt row.
  if (Number.isNaN(date.getTime())) throw bad(column);
  return date;
}

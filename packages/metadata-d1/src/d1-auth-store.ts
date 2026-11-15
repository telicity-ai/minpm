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
  /** `[["scope","@acme"],["package","@acme/ui"]]` 형태. token_grants를 한 번의 왕복으로 읽으려고 SQL에서 만든다. */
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
 * D1 기반 AuthStore (ADR-06, ADR-07). `tokens`, `token_grants`, `auth_codes`, `trusted_publishers`, `oidc_jtis`만 읽고 쓴다.
 * 패키지 테이블에는 닿지 않는다 (INV-4).
 *
 * 만료·회수 필터는 걸지 않는다(판정은 호출자 몫). 저장된 값이 깨져 있으면 null이 아니라 오류를 던진다(fail-closed,
 * 인증 쪽에서 닫힌다). 오류 메시지에는 public_id만 넣고 token_hash는 넣지 않는다.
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
    // 토큰과 grant를 한 batch(트랜잭션)로 쓴다. public_id UNIQUE 제약이 중복을 막는다(덮어쓰지 않고 던진다).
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
    // 만료된 code를 같은 batch에서 정리한다. batch는 하나의 트랜잭션이라 INSERT가 실패하면 정리도 되돌아간다.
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
    // DELETE ... RETURNING 한 문장이라 같은 code를 동시에 꺼내도 행을 받는 쪽은 하나다.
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
    // 만료된 jti를 같은 batch에서 정리한다. (issuer, jti) PRIMARY KEY가 두 번째 기록을 막는다.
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
    // token_grants는 ON DELETE CASCADE로 함께 지워진다.
    const result = await this.#db
      .prepare("DELETE FROM tokens WHERE issued_via = 'oidc' AND expires_at <= ?1")
      .bind(expiresBefore.getTime())
      .run();
    return result.meta.changes;
  }
}

function toAuthCode(row: AuthCodeRow): AuthCodeRecord {
  // 오류 메시지에 code_hash는 넣지 않는다.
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

/** `json_group_array(json_array(kind, value))`를 읽는다. 모르는 kind가 있으면 넓히지 않고 깨진 행으로 본다. */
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
  // Date 범위(±8.64e15)를 넘으면 Invalid Date가 된다. 만료 비교가 NaN으로 false가 되어 fail-open이 되므로 깨진 행으로 본다.
  if (Number.isNaN(date.getTime())) throw bad(column);
  return date;
}

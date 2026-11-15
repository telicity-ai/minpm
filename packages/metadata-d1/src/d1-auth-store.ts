import type { AuthCodeRecord, AuthStore, TokenIssuedVia, TokenPermission, TokenRecord } from "@minpm/storage-ports";

const ISSUED_VIA: readonly string[] = ["cli", "web", "device", "oidc"] satisfies TokenIssuedVia[];
const PERMISSIONS: readonly string[] = ["read", "publish", "admin"] satisfies TokenPermission[];

interface TokenRow {
  public_id: string;
  token_hash: string;
  label: string | null;
  subject: string | null;
  issued_via: string;
  scopes_json: string;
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

/**
 * D1 기반 AuthStore (ADR-06). `tokens`와 `auth_codes`만 읽고 쓴다. 패키지 테이블에는 닿지 않는다 (INV-4).
 *
 * 만료·회수 필터는 걸지 않는다(판정은 호출자 몫). 저장된 값이 깨져 있으면 null이 아니라 오류를 던진다(fail-closed,
 * 인증 쪽에서 401로 닫힌다). 오류 메시지에는 public_id만 넣고 token_hash는 넣지 않는다.
 */
export class D1AuthStore implements AuthStore {
  readonly #db: D1Database;

  constructor(db: D1Database) {
    this.#db = db;
  }

  async findTokenByPublicId(publicId: string): Promise<TokenRecord | null> {
    const row = await this.#db
      .prepare(
        "SELECT public_id, token_hash, label, subject, issued_via, scopes_json, expires_at, revoked_at, created_at FROM tokens WHERE public_id = ?1",
      )
      .bind(publicId)
      .first<TokenRow>();
    return row === null ? null : toRecord(row);
  }

  async insertToken(record: TokenRecord): Promise<void> {
    const scopes: { permission: TokenPermission; packageScopes?: string[] } = { permission: record.permission };
    if (record.packageScopes !== null) {
      scopes.packageScopes = record.packageScopes;
    }
    // public_id UNIQUE 제약이 중복을 막는다(덮어쓰지 않고 던진다).
    await this.#db
      .prepare(
        "INSERT INTO tokens (public_id, token_hash, label, subject, issued_via, scopes_json, expires_at, revoked_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
      )
      .bind(
        record.publicId,
        record.tokenHash,
        record.label,
        record.subject,
        record.issuedVia,
        JSON.stringify(scopes),
        record.expiresAt.getTime(),
        record.revokedAt?.getTime() ?? null,
        record.createdAt.getTime(),
      )
      .run();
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
  const { permission, packageScopes } = parseScopes(row.scopes_json, bad);

  return {
    publicId: row.public_id,
    tokenHash: row.token_hash,
    label: row.label,
    subject: row.subject,
    issuedVia: row.issued_via as TokenIssuedVia,
    permission,
    packageScopes,
    createdAt: toDate(row.created_at, "created_at", bad),
    expiresAt: toDate(row.expires_at, "expires_at", bad),
    revokedAt: row.revoked_at === null ? null : toDate(row.revoked_at, "revoked_at", bad),
  };
}

function parseScopes(
  json: unknown,
  bad: (why: string) => Error,
): { permission: TokenPermission; packageScopes: string[] | null } {
  let parsed: unknown;
  try {
    parsed = typeof json === "string" ? JSON.parse(json) : undefined;
  } catch {
    throw bad("scopes_json is not valid JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw bad("scopes_json shape");
  const { permission, packageScopes } = parsed as { permission?: unknown; packageScopes?: unknown };
  if (typeof permission !== "string" || !PERMISSIONS.includes(permission)) throw bad("scopes_json.permission");
  if (packageScopes === undefined) return { permission: permission as TokenPermission, packageScopes: null };
  if (!Array.isArray(packageScopes) || packageScopes.some((s) => typeof s !== "string")) {
    throw bad("scopes_json.packageScopes");
  }
  return { permission: permission as TokenPermission, packageScopes: packageScopes as string[] };
}

function toDate(ms: unknown, column: string, bad: (why: string) => Error): Date {
  if (typeof ms !== "number" || !Number.isSafeInteger(ms)) throw bad(column);
  const date = new Date(ms);
  // Date 범위(±8.64e15)를 넘으면 Invalid Date가 된다. 만료 비교가 NaN으로 false가 되어 fail-open이 되므로 깨진 행으로 본다.
  if (Number.isNaN(date.getTime())) throw bad(column);
  return date;
}

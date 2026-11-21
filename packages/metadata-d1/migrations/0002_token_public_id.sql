-- ADR-06: tokens are `minpm_<public_id>_<secret>` and are looked up by public_id in one query (§6.1 "prefix lookup").
-- Record the issuer subject and issued_via. Tokens without an expiry are not created (expires_at NOT NULL).
--
-- SQLite cannot alter a column to NOT NULL or add a UNIQUE column, so the table is recreated.
-- At 0001 there was no way to issue tokens, so there are no rows to migrate. Existing rows lack public_id and are dropped.
-- scopes_json is `{"permission":"read|publish|admin","packageScopes":["@acme"]}` (omitted packageScopes = unrestricted).

DROP TABLE tokens;

CREATE TABLE tokens (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  -- hex of HMAC-SHA256(TOKEN_PEPPER, secret). Token plaintext is not stored (§6.1).
  token_hash TEXT NOT NULL,
  label TEXT,
  subject TEXT,
  issued_via TEXT NOT NULL CHECK (issued_via IN ('cli', 'web', 'device', 'oidc')),
  scopes_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);

-- `minpm token revoke --subject` revokes every token for a subject at once (ADR-06 §4).
CREATE INDEX tokens_subject ON tokens (subject);

UPDATE settings SET value_json = '2' WHERE key = 'schema_version';

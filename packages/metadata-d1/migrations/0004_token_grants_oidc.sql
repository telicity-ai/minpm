-- ADR-07: CI OIDC exchange (npm trusted publishing).
--
-- 1. Move token permissions from scopes_json (JSON) to CHECK columns and the token_grants table (ADR-07 §5).
--    Adding a JSON key lets old code ignore unknown keys and widen access (fail-open). Changing columns makes old code fail (fail-closed).
--    'all' means no package restriction. 'listed' allows only rows in token_grants. 'listed' with no rows allows nothing.
-- 2. Create trust policies (trusted_publishers) and the jti of exchanged JWTs (oidc_jtis) (ADR-07 §4, §6).
--
-- Destructive migration: tokens is recreated. Back up D1 before applying (docs/operations/upgrade.md).
-- Existing rows are converted and copied. Broken scopes_json rows that current code also cannot use become revoked tokens that allow nothing.
-- Auth-state tables. Do not mix with package data (packages, versions, dist_tags) (ADR-06 §6, INV-4).

-- Validate existing scopes_json once up front. CASE evaluates left to right, so json functions are not called on broken JSON.
-- Shape rules match the previous code (parseScopes): an object, permission is read, publish, or admin, packageScopes is absent or a string array.
CREATE TABLE token_scopes_0004 AS
SELECT
  id,
  scopes_json,
  CASE
    WHEN NOT json_valid(scopes_json) THEN 0
    WHEN json_type(scopes_json) <> 'object' THEN 0
    WHEN coalesce(json_type(scopes_json, '$.permission'), '') <> 'text' THEN 0
    WHEN json_extract(scopes_json, '$.permission') NOT IN ('read', 'publish', 'admin') THEN 0
    WHEN json_type(scopes_json, '$.packageScopes') IS NULL THEN 1
    WHEN json_type(scopes_json, '$.packageScopes') <> 'array' THEN 0
    WHEN EXISTS (SELECT 1 FROM json_each(scopes_json, '$.packageScopes') AS e WHERE e.type <> 'text') THEN 0
    ELSE 1
  END AS ok
FROM tokens;

CREATE TABLE tokens_0004 (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  -- hex of HMAC-SHA256(TOKEN_PEPPER, secret). Token plaintext is not stored (§6.1).
  token_hash TEXT NOT NULL,
  label TEXT,
  subject TEXT,
  issued_via TEXT NOT NULL CHECK (issued_via IN ('cli', 'web', 'device', 'oidc')),
  permission TEXT NOT NULL CHECK (permission IN ('read', 'publish', 'admin')),
  package_access TEXT NOT NULL CHECK (package_access IN ('all', 'listed')),
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);

INSERT INTO tokens_0004 (
  id, public_id, token_hash, label, subject, issued_via, permission, package_access, expires_at, revoked_at, created_at
)
SELECT
  t.id,
  t.public_id,
  t.token_hash,
  t.label,
  t.subject,
  t.issued_via,
  CASE WHEN s.ok = 1 THEN json_extract(t.scopes_json, '$.permission') ELSE 'read' END,
  CASE WHEN s.ok <> 1 THEN 'listed' WHEN json_type(t.scopes_json, '$.packageScopes') IS NULL THEN 'all' ELSE 'listed' END,
  t.expires_at,
  CASE WHEN s.ok = 1 THEN t.revoked_at ELSE coalesce(t.revoked_at, CAST(strftime('%s', 'now') AS INTEGER) * 1000) END,
  t.created_at
FROM tokens AS t
JOIN token_scopes_0004 AS s ON s.id = t.id;

DROP TABLE tokens;

ALTER TABLE tokens_0004 RENAME TO tokens;

-- `minpm token revoke --subject` revokes every token for a subject at once (ADR-06 §4).
CREATE INDEX tokens_subject ON tokens (subject);

-- Used when purging expired oidc tokens (ADR-07 §9).
CREATE INDEX tokens_issued_via_expires_at ON tokens (issued_via, expires_at);

CREATE TABLE token_grants (
  token_id INTEGER NOT NULL REFERENCES tokens (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('scope', 'package')),
  -- scope is `@acme`; package is `@acme/ui`.
  value TEXT NOT NULL,
  PRIMARY KEY (token_id, kind, value)
);

-- Used to find tokens that can access this package or scope.
CREATE INDEX token_grants_value ON token_grants (kind, value);

-- Broken rows (ok = 0) do not copy grants. Only JSON that passed validation is passed to json_each.
INSERT INTO token_grants (token_id, kind, value)
SELECT DISTINCT s.id, 'scope', e.value
FROM token_scopes_0004 AS s, json_each(CASE WHEN s.ok = 1 THEN s.scopes_json ELSE '{}' END, '$.packageScopes') AS e;

DROP TABLE token_scopes_0004;

-- ADR-07 §4: trust policy shaped like an npmjs.com trusted publisher. Written by the operator CLI (`minpm trust ...`).
-- Every value is compared exactly, case-sensitively. A NULL environment is not checked.
CREATE TABLE trusted_publishers (
  id INTEGER PRIMARY KEY,
  package_name TEXT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('github')),
  owner TEXT NOT NULL,
  repository TEXT NOT NULL,
  workflow TEXT NOT NULL,
  environment TEXT CHECK (environment IS NULL OR environment <> ''),
  created_at INTEGER NOT NULL
);

-- Prevent inserting the same policy twice. NULLs are distinct under UNIQUE, so environment is compared with coalesce.
CREATE UNIQUE INDEX trusted_publishers_unique ON trusted_publishers (
  package_name, provider, owner, repository, workflow, coalesce(environment, '')
);

-- ADR-07 §6: (issuer, jti) of the OIDC JWT used in an exchange. Kept only until the JWT exp; expired rows are deleted on record.
CREATE TABLE oidc_jtis (
  issuer TEXT NOT NULL,
  jti TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER NOT NULL,
  PRIMARY KEY (issuer, jti)
);

CREATE INDEX oidc_jtis_expires_at ON oidc_jtis (expires_at);

UPDATE settings SET value_json = '4' WHERE key = 'schema_version';

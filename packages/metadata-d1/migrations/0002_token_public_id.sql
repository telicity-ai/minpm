-- ADR-06: 토큰은 `minpm_<public_id>_<secret>` 형식이고 public_id로 한 번에 조회한다 (§6.1 "prefix 조회").
-- 발급 주체(subject)와 경로(issued_via)를 기록하고, 만료 없는 토큰은 만들지 않는다(expires_at NOT NULL).
--
-- SQLite는 컬럼을 NOT NULL로 바꾸거나 UNIQUE 컬럼을 추가할 수 없어 테이블을 다시 만든다.
-- 0001 시점에는 토큰을 발급하는 수단이 없었으므로 옮길 행이 없다. 기존 행은 public_id가 없어 쓸 수 없으므로 버린다.
-- scopes_json은 `{"permission":"read|publish|admin","packageScopes":["@acme"]}` 형태다 (packageScopes 생략 = 제한 없음).

DROP TABLE tokens;

CREATE TABLE tokens (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  -- HMAC-SHA256(TOKEN_PEPPER, secret)의 hex. 토큰 원문은 저장하지 않는다 (§6.1).
  token_hash TEXT NOT NULL,
  label TEXT,
  subject TEXT,
  issued_via TEXT NOT NULL CHECK (issued_via IN ('cli', 'web', 'device', 'oidc')),
  scopes_json TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);

-- `minpm token revoke --subject`가 주체별로 한꺼번에 회수한다 (ADR-06 §4).
CREATE INDEX tokens_subject ON tokens (subject);

UPDATE settings SET value_json = '2' WHERE key = 'schema_version';

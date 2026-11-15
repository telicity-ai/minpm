-- ADR-07: CI OIDC 교환(npm trusted publishing).
--
-- 1. 토큰 권한을 scopes_json(JSON)에서 CHECK가 있는 컬럼과 token_grants 테이블로 옮긴다 (ADR-07 §5).
--    JSON에 키를 더하면 이전 코드가 모르는 키를 무시해서 권한이 넓어진다(fail-open). 컬럼을 바꾸면 이전 코드는 실패한다(fail-closed).
--    'all'은 패키지 제한 없음, 'listed'는 token_grants에 있는 것만 허용한다. 'listed'에 행이 없으면 아무것도 허용하지 않는다.
-- 2. 신뢰 정책(trusted_publishers)과 교환에 쓴 JWT의 jti(oidc_jtis)를 만든다 (ADR-07 §4, §6).
--
-- destructive migration이다: tokens를 다시 만든다. 적용 전에 D1을 백업한다 (docs/operations/upgrade.md).
-- 기존 행은 변환해 옮긴다. 지금 코드도 쓰지 못하는 깨진 scopes_json 행은 아무것도 허용하지 않는 회수된 토큰으로 옮긴다.
-- auth 상태 테이블이다. 패키지 데이터(packages·versions·dist_tags)와 섞지 않는다 (ADR-06 §6, INV-4).

-- 기존 scopes_json을 한 번만 검사해 둔다. CASE는 왼쪽부터 평가하므로 깨진 JSON에 json 함수를 부르지 않는다.
-- 형식 규칙은 이전 코드(parseScopes)와 같다: 객체, permission은 read·publish·admin, packageScopes는 없거나 문자열 배열.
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
  -- HMAC-SHA256(TOKEN_PEPPER, secret)의 hex. 토큰 원문은 저장하지 않는다 (§6.1).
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

-- `minpm token revoke --subject`가 주체별로 한꺼번에 회수한다 (ADR-06 §4).
CREATE INDEX tokens_subject ON tokens (subject);

-- 만료된 oidc 토큰을 정리할 때 쓴다 (ADR-07 §9).
CREATE INDEX tokens_issued_via_expires_at ON tokens (issued_via, expires_at);

CREATE TABLE token_grants (
  token_id INTEGER NOT NULL REFERENCES tokens (id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('scope', 'package')),
  -- scope는 `@acme`, package는 `@acme/ui` 형태다.
  value TEXT NOT NULL,
  PRIMARY KEY (token_id, kind, value)
);

-- "이 패키지·scope에 접근할 수 있는 토큰"을 찾을 때 쓴다.
CREATE INDEX token_grants_value ON token_grants (kind, value);

-- 깨진 행(ok = 0)은 grant를 옮기지 않는다. json_each에는 검사를 통과한 JSON만 넘긴다.
INSERT INTO token_grants (token_id, kind, value)
SELECT DISTINCT s.id, 'scope', e.value
FROM token_scopes_0004 AS s, json_each(CASE WHEN s.ok = 1 THEN s.scopes_json ELSE '{}' END, '$.packageScopes') AS e;

DROP TABLE token_scopes_0004;

-- ADR-07 §4: npmjs.com trusted publisher와 같은 모양의 신뢰 정책. 운영자 CLI(`minpm trust ...`)가 쓴다.
-- 모든 값은 대소문자를 구분해 정확히 비교한다. environment가 NULL이면 검사하지 않는다.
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

-- 같은 정책을 두 번 넣지 못하게 한다. NULL끼리는 UNIQUE에서 다르게 취급되므로 environment는 coalesce로 비교한다.
CREATE UNIQUE INDEX trusted_publishers_unique ON trusted_publishers (
  package_name, provider, owner, repository, workflow, coalesce(environment, '')
);

-- ADR-07 §6: 교환에 쓴 OIDC JWT의 (issuer, jti). JWT의 exp까지만 남기고, 기록할 때 만료된 행을 지운다.
CREATE TABLE oidc_jtis (
  issuer TEXT NOT NULL,
  jti TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER NOT NULL,
  PRIMARY KEY (issuer, jti)
);

CREATE INDEX oidc_jtis_expires_at ON oidc_jtis (expires_at);

UPDATE settings SET value_json = '4' WHERE key = 'schema_version';

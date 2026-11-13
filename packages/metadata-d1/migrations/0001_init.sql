-- §3.2 최소 D1 스키마. 시각 값은 모두 Unix epoch milliseconds(INTEGER)로 저장한다.

CREATE TABLE packages (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE versions (
  id INTEGER PRIMARY KEY,
  package_id INTEGER NOT NULL REFERENCES packages (id),
  version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('STAGING', 'AVAILABLE', 'FAILED')),
  blob_key TEXT,
  integrity TEXT,
  shasum TEXT,
  size_bytes INTEGER,
  manifest_json TEXT,
  reservation_id TEXT,
  lease_expires_at INTEGER,
  published_at INTEGER,
  -- INV-1: 같은 (package, version)은 하나뿐이다. reserveVersion 충돌 감지에 쓴다.
  UNIQUE (package_id, version),
  -- INV-2: AVAILABLE 버전은 검증된 tarball 객체를 가리켜야 한다.
  CHECK (
    status <> 'AVAILABLE'
    OR (blob_key IS NOT NULL AND integrity IS NOT NULL AND shasum IS NOT NULL AND published_at IS NOT NULL)
  )
);

-- reconcile이 임대 만료 STAGING을 찾는 경로 (§5.2)
CREATE INDEX versions_status_lease ON versions (status, lease_expires_at);

CREATE TABLE dist_tags (
  package_id INTEGER NOT NULL REFERENCES packages (id),
  tag TEXT NOT NULL,
  version_id INTEGER NOT NULL REFERENCES versions (id),
  PRIMARY KEY (package_id, tag)
);

CREATE TABLE tokens (
  id INTEGER PRIMARY KEY,
  -- pepper keyed hash만 저장하고 토큰 원문은 저장하지 않는다 (§6.1).
  token_hash TEXT NOT NULL UNIQUE,
  label TEXT,
  scopes_json TEXT NOT NULL,
  expires_at INTEGER,
  revoked_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL
);

INSERT INTO settings (key, value_json) VALUES ('schema_version', '1');

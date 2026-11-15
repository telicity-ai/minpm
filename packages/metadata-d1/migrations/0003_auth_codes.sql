-- ADR-06 §3: `minpm login`(loopback + PKCE)의 일회용 code.
-- code 원문은 저장하지 않고 SHA-256 hex만 저장한다. 60초 안에 만료되고 꺼낼 때 지워서 한 번만 쓸 수 있다.
-- auth 상태 테이블이다. 패키지 데이터(packages·versions·dist_tags)와 섞지 않는다 (ADR-06 §6, INV-4).

CREATE TABLE auth_codes (
  code_hash TEXT PRIMARY KEY,
  -- base64url(SHA-256(code_verifier)). code_challenge_method는 S256만 받는다.
  code_challenge TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  -- 승인한 사람의 Access 이메일. 발급할 토큰의 subject가 된다.
  subject TEXT NOT NULL,
  permission TEXT NOT NULL CHECK (permission IN ('read', 'publish', 'admin')),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

-- 만료된 code를 지울 때 쓴다.
CREATE INDEX auth_codes_expires_at ON auth_codes (expires_at);

UPDATE settings SET value_json = '3' WHERE key = 'schema_version';

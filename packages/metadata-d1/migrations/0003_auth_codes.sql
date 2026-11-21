-- ADR-06 §3: one-time code for `minpm login` (loopback + PKCE).
-- Store only the SHA-256 hex, not the code plaintext. Expires within 60s and is deleted on take, so it can be used once.
-- Auth-state table. Do not mix with package data (packages, versions, dist_tags) (ADR-06 §6, INV-4).

CREATE TABLE auth_codes (
  code_hash TEXT PRIMARY KEY,
  -- base64url(SHA-256(code_verifier)). code_challenge_method accepts S256 only.
  code_challenge TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  -- Access email of the approver. Becomes the subject of the issued token.
  subject TEXT NOT NULL,
  permission TEXT NOT NULL CHECK (permission IN ('read', 'publish', 'admin')),
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

-- Used when deleting expired codes.
CREATE INDEX auth_codes_expires_at ON auth_codes (expires_at);

UPDATE settings SET value_json = '3' WHERE key = 'schema_version';

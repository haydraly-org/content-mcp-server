CREATE TABLE IF NOT EXISTS people (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  link_hash TEXT NOT NULL,
  link_version INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people(id),
  platform TEXT NOT NULL CHECK (platform IN ('linkedin','facebook','instagram','threads','tiktok')),
  external_id TEXT NOT NULL,
  name TEXT NOT NULL,
  token_enc TEXT,
  refresh_enc TEXT,
  expires_at INTEGER,
  connected INTEGER NOT NULL DEFAULT 1,
  updated_at INTEGER NOT NULL,
  UNIQUE (person_id, platform, external_id)
);
CREATE TABLE IF NOT EXISTS media (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people(id),
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  person_id TEXT NOT NULL REFERENCES people(id),
  account_id TEXT NOT NULL REFERENCES accounts(id),
  text TEXT NOT NULL,
  media_id TEXT REFERENCES media(id),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN
    ('draft','approved','publishing','processing','published','sent_to_inbox','dry_run','failed','needs_check')),
  version INTEGER NOT NULL DEFAULT 1,
  scheduled_at INTEGER NOT NULL,
  approved_at INTEGER,
  claimed_at INTEGER,
  container_id TEXT,
  external_id TEXT,
  error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS posts_due ON posts(status, scheduled_at);
CREATE INDEX IF NOT EXISTS posts_person ON posts(person_id, created_at);
CREATE TABLE IF NOT EXISTS login_failures (ip TEXT NOT NULL, at INTEGER NOT NULL);

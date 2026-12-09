-- Phase 6: companies, users with Google/Telegram identities, invites.
-- Approved "start fresh": operational data is cleared and password admins are dropped.
DELETE FROM events;
DELETE FROM devices;
DELETE FROM agents;
DELETE FROM sites;
DROP TABLE admins;

CREATE TABLE companies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
  name TEXT NOT NULL,
  email TEXT,
  avatar_url TEXT,
  created_at INTEGER NOT NULL,
  last_login_at INTEGER
);
CREATE INDEX idx_users_company ON users(company_id);

CREATE TABLE user_identities (
  provider TEXT NOT NULL,                -- google|telegram|dev
  subject TEXT NOT NULL,                 -- provider's user id
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email TEXT,
  username TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (provider, subject)
);
CREATE INDEX idx_identities_user ON user_identities(user_id);

CREATE TABLE invites (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('owner', 'member')),
  token_hash TEXT UNIQUE NOT NULL,       -- sha256 of the token in the link
  created_by TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  used_by TEXT
);
CREATE INDEX idx_invites_company ON invites(company_id);

-- Nullable at the SQL level (ALTER TABLE cannot add NOT NULL + FK); the API always sets it.
ALTER TABLE sites ADD COLUMN company_id TEXT REFERENCES companies(id) ON DELETE CASCADE;
CREATE INDEX idx_sites_company ON sites(company_id);

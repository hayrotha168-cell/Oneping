-- Connect a board by QR code: the board asks for a code and shows it, a signed-in user picks the site,
-- and the board fetches its token with the secret only it knows. Rows live for 10 minutes.
CREATE TABLE pairings (
  code TEXT PRIMARY KEY,
  secret_hash TEXT NOT NULL UNIQUE,
  hostname TEXT NOT NULL,
  version TEXT NOT NULL,
  local_ip TEXT,
  public_ip TEXT,
  site_id TEXT REFERENCES sites(id) ON DELETE CASCADE,
  agent_id TEXT,
  expires_at INTEGER NOT NULL
);
CREATE INDEX idx_pairings_expires ON pairings(expires_at);

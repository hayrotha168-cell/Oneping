-- Network scans run by a site's agent (dashboard: Devices → Scan network). Only the last few are kept.
CREATE TABLE scans (
  id TEXT PRIMARY KEY,
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  range TEXT,                 -- what was asked for; NULL = the agent PC's own network
  network TEXT,               -- what the agent scanned, e.g. 192.168.1.0/24
  status TEXT NOT NULL CHECK (status IN ('pending', 'running', 'done', 'failed')),
  hosts TEXT,                 -- JSON array of ScanHost when done
  error TEXT,
  requested_by TEXT,
  requested_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER
);
CREATE INDEX scans_site ON scans (site_id, requested_at DESC);

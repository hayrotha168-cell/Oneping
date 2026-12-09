-- Client logo per site. The image lives in its own table so `SELECT * FROM sites` stays small;
-- sites.logo_updated_at versions the logo URL (NULL = no logo).
CREATE TABLE site_logos (
  site_id TEXT PRIMARY KEY REFERENCES sites(id) ON DELETE CASCADE,
  content_type TEXT NOT NULL,          -- image/png | image/jpeg | image/webp
  data BLOB NOT NULL,
  updated_at INTEGER NOT NULL
);
ALTER TABLE sites ADD COLUMN logo_updated_at INTEGER;

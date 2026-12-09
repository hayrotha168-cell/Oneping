-- Device types become a per-company list (owners add, rename, remove). devices.type stores the
-- type's name, so reports, PDFs and alerts show it directly; a rename updates the devices too.
CREATE TABLE device_types (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL COLLATE NOCASE,
  position INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (company_id, name)
);

-- Devices every new site of the company starts with ("gateway" = the agent PC's default gateway).
CREATE TABLE default_devices (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  ip TEXT NOT NULL,
  type TEXT NOT NULL,
  position INTEGER NOT NULL
);
CREATE INDEX default_devices_company ON default_devices(company_id, position);

-- Same lists as DEFAULT_DEVICE_TYPES / DEFAULT_SITE_DEVICES in packages/shared, for existing companies.
INSERT INTO device_types (company_id, name, position, created_at) SELECT id, 'Router', 1, CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM companies;
INSERT INTO device_types (company_id, name, position, created_at) SELECT id, 'Switch', 2, CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM companies;
INSERT INTO device_types (company_id, name, position, created_at) SELECT id, 'Access point', 3, CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM companies;
INSERT INTO device_types (company_id, name, position, created_at) SELECT id, 'NVR', 4, CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM companies;
INSERT INTO device_types (company_id, name, position, created_at) SELECT id, 'Camera', 5, CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM companies;
INSERT INTO device_types (company_id, name, position, created_at) SELECT id, 'Server', 6, CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM companies;
INSERT INTO device_types (company_id, name, position, created_at) SELECT id, 'Domain name', 7, CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM companies;
INSERT INTO device_types (company_id, name, position, created_at) SELECT id, 'Other', 8, CAST(unixepoch('subsec') * 1000 AS INTEGER) FROM companies;

INSERT INTO default_devices (id, company_id, name, ip, type, position) SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-8' || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))), id, 'Gateway', 'gateway', 'Router', 1 FROM companies;
INSERT INTO default_devices (id, company_id, name, ip, type, position) SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-8' || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))), id, 'Google', 'www.google.com', 'Domain name', 2 FROM companies;
INSERT INTO default_devices (id, company_id, name, ip, type, position) SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-8' || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))), id, 'Cloudflare', 'www.cloudflare.com', 'Domain name', 3 FROM companies;
INSERT INTO default_devices (id, company_id, name, ip, type, position) SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-8' || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))), id, 'TC', 'www.tc.com.kh', 'Domain name', 4 FROM companies;
INSERT INTO default_devices (id, company_id, name, ip, type, position) SELECT lower(hex(randomblob(4))) || '-' || lower(hex(randomblob(2))) || '-4' || substr(lower(hex(randomblob(2))), 2) || '-8' || substr(lower(hex(randomblob(2))), 2) || '-' || lower(hex(randomblob(6))), id, 'Facebook', 'www.facebook.com', 'Domain name', 5 FROM companies;

UPDATE devices SET type = CASE type
  WHEN 'router' THEN 'Router' WHEN 'switch' THEN 'Switch' WHEN 'ap' THEN 'Access point'
  WHEN 'nvr' THEN 'NVR' WHEN 'camera' THEN 'Camera' WHEN 'server' THEN 'Server'
  ELSE 'Other' END;
-- Agents pick up the renamed types with their next config fetch.
UPDATE sites SET config_version = config_version + 1;

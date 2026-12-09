-- Site location for the dashboard map (WGS84 degrees). Both NULL = no pin yet.
ALTER TABLE sites ADD COLUMN latitude REAL;
ALTER TABLE sites ADD COLUMN longitude REAL;

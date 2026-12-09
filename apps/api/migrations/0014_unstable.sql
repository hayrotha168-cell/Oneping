-- UNSTABLE device state: a device that failed at least unstable_fails of its last unstable_window pings
-- and answers again is UNSTABLE (0 = off). DOWN still follows fail_threshold.
ALTER TABLE sites ADD COLUMN unstable_window INTEGER NOT NULL DEFAULT 5;
ALTER TABLE sites ADD COLUMN unstable_fails INTEGER NOT NULL DEFAULT 2;

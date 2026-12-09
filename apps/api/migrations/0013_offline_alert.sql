-- Per-site switch for the Telegram alert when the agent goes offline (and back online). 1 = on.
ALTER TABLE sites ADD COLUMN offline_alert INTEGER NOT NULL DEFAULT 1;

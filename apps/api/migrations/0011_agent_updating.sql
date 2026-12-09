-- While an agent installs an update (it restarts), the site-offline alert waits until this time.
ALTER TABLE sites ADD COLUMN agent_updating_until INTEGER;

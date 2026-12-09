-- Force update: the agent installs the approved version on its own (agents 0.1.5+), without the popup.
ALTER TABLE sites ADD COLUMN agent_update_force INTEGER NOT NULL DEFAULT 0;

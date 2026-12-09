-- Phase 7: agent version manager. An owner approves a version per site; the site's agent then
-- offers that update to the PC user. NULL = no update approved.
ALTER TABLE sites ADD COLUMN agent_update_to TEXT;

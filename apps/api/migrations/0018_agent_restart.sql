-- Restart from the dashboard: when a user asked for it (cleared once the agent was told).
ALTER TABLE sites ADD COLUMN agent_restart_at INTEGER;
-- Daily restart at this local time (HH:MM, Asia/Phnom_Penh); NULL = off.
ALTER TABLE sites ADD COLUMN auto_restart_time TEXT;
-- The last scheduled restart that was handed out (or when the schedule was set).
ALTER TABLE sites ADD COLUMN last_auto_restart_at INTEGER;

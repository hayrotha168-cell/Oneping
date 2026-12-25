-- Daily shutdown of the agent's PC at this local time (HH:MM, Asia/Phnom_Penh); NULL = off.
ALTER TABLE sites ADD COLUMN auto_shutdown_time TEXT;
-- The last shutdown that was handed out (or when the schedule was set).
ALTER TABLE sites ADD COLUMN last_auto_shutdown_at INTEGER;
-- The agent said its PC is shutting down now: going offline is planned, so no Telegram alert.
ALTER TABLE sites ADD COLUMN agent_shutdown_at INTEGER;

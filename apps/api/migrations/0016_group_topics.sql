-- The alert log and the daily report can go to a forum topic of their group: "/connect" or "/report"
-- sent inside a topic stores its thread. NULL = the group itself (General).
ALTER TABLE sites ADD COLUMN telegram_thread_id INTEGER;
ALTER TABLE sites ADD COLUMN telegram_report_thread_id INTEGER;

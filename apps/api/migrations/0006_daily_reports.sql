-- Daily PDF report: a second Telegram chat for reports (telegram_chat_id stays the alert log),
-- the local send time (HH:MM, Asia/Phnom_Penh) and the scheduled instant of the last report sent,
-- which keeps the cron from sending the same day's report twice.
ALTER TABLE sites ADD COLUMN telegram_report_chat_id TEXT;
ALTER TABLE sites ADD COLUMN report_time TEXT NOT NULL DEFAULT '08:00';
ALTER TABLE sites ADD COLUMN last_report_at INTEGER;

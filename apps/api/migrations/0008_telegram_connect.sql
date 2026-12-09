-- Link Telegram groups from inside Telegram (like RoomRental): the site's code is sent in the group
-- as "/connect <code>" (alert log) or "/report <code>" (daily report); the bot webhook saves the chat.
ALTER TABLE sites ADD COLUMN telegram_link_code TEXT;
ALTER TABLE sites ADD COLUMN telegram_chat_title TEXT;
ALTER TABLE sites ADD COLUMN telegram_report_chat_title TEXT;
CREATE UNIQUE INDEX sites_telegram_link_code ON sites (telegram_link_code);

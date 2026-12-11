-- Telegram forum topics: alerts for a device type go to one topic (chat + message thread).
-- Linked by sending "/topic <code> <type>" inside the topic. Types without a row use the site's alert group.
CREATE TABLE telegram_topics (
  site_id TEXT NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  device_type TEXT NOT NULL COLLATE NOCASE,
  chat_id TEXT NOT NULL,
  thread_id INTEGER NOT NULL,
  chat_title TEXT,
  topic_name TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (site_id, device_type)
);

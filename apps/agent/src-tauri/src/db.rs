//! Local SQLite: cached config, cached devices with their state, and the offline event queue.

use std::path::Path;

use anyhow::{Context, Result};
use rusqlite::{Connection, OptionalExtension, params};

use crate::model::{AgentConfig, CachedDevice, DeviceStatus, LogEntry, QueuedEvent};

const MIGRATIONS: &[&str] = &[
    // v1
    "CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT NOT NULL);
     CREATE TABLE devices (
       id TEXT PRIMARY KEY,
       name TEXT NOT NULL,
       ip TEXT NOT NULL,
       type TEXT NOT NULL,
       status TEXT NOT NULL DEFAULT 'unknown',
       latency_ms INTEGER,
       down_since INTEGER
     );
     CREATE TABLE events_queue (
       id TEXT PRIMARY KEY,
       payload TEXT NOT NULL,
       synced INTEGER NOT NULL DEFAULT 0,
       created_at INTEGER NOT NULL
     );
     CREATE INDEX idx_events_queue_unsynced ON events_queue(synced, created_at);",
    // v2: the 7-day log shown in the agent window (name and IP kept, devices may be removed later)
    "CREATE TABLE event_log (
       id TEXT PRIMARY KEY,
       device_id TEXT NOT NULL,
       device_name TEXT NOT NULL,
       ip TEXT NOT NULL,
       event TEXT NOT NULL,
       latency_ms INTEGER,
       downtime_sec INTEGER,
       occurred_at INTEGER NOT NULL
     );
     CREATE INDEX idx_event_log_time ON event_log(occurred_at);",
];

/// Keys in the `config` table.
pub mod keys {
    pub const API_URL: &str = "api_url";
    pub const AGENT_ID: &str = "agent_id";
    pub const AGENT_TOKEN: &str = "agent_token";
    pub const SITE_ID: &str = "site_id";
    pub const CONFIG_VERSION: &str = "config_version";
    pub const CONFIG_JSON: &str = "config_json";
    /// Why the agent was reset (shown on the connect form); cleared by the next registration.
    pub const RESET_NOTICE: &str = "reset_notice";
    /// The API URL before a reset, to prefill the connect form.
    pub const LAST_API_URL: &str = "last_api_url";
}

pub const RETENTION_MS: i64 = 30 * 24 * 3600 * 1000;
/// How long the agent window keeps its event log.
pub const LOG_RETENTION_MS: i64 = 7 * 24 * 3600 * 1000;

pub struct Db {
    conn: Connection,
}

impl Db {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir).context("create data dir")?;
        }
        let conn = Connection::open(path).context("open sqlite")?;
        Self::init(conn)
    }

    pub fn open_in_memory() -> Result<Self> {
        Self::init(Connection::open_in_memory()?)
    }

    fn init(conn: Connection) -> Result<Self> {
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        let version: i64 = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
        for (i, sql) in MIGRATIONS
            .iter()
            .enumerate()
            .skip(usize::try_from(version)?)
        {
            conn.execute_batch(&format!(
                "BEGIN; {sql} PRAGMA user_version = {}; COMMIT;",
                i + 1
            ))
            .with_context(|| format!("migration {}", i + 1))?;
        }
        Ok(Self { conn })
    }

    // ---------- key/value config ----------

    pub fn get(&self, key: &str) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row("SELECT value FROM config WHERE key = ?", [key], |r| {
                r.get(0)
            })
            .optional()?)
    }

    pub fn set(&self, key: &str, value: &str) -> Result<()> {
        self.conn.execute(
            "INSERT INTO config (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )?;
        Ok(())
    }

    /// Forgets everything: registration, cached config, devices and queued events (the API
    /// rejected this agent, so they can never be delivered).
    pub fn reset_all(&self) -> Result<()> {
        self.conn
            .execute_batch("DELETE FROM config; DELETE FROM devices; DELETE FROM events_queue; DELETE FROM event_log;")?;
        Ok(())
    }

    /// Forgets registration and cached config. Keeps the event queue.
    pub fn clear_registration(&self) -> Result<()> {
        self.conn
            .execute_batch("DELETE FROM config; DELETE FROM devices;")?;
        Ok(())
    }

    pub fn cached_config(&self) -> Result<Option<AgentConfig>> {
        match self.get(keys::CONFIG_JSON)? {
            Some(json) => Ok(serde_json::from_str(&json).ok()),
            None => Ok(None),
        }
    }

    /// Stores a new config and replaces the device list, keeping state of devices that remain.
    pub fn save_config(&mut self, cfg: &AgentConfig) -> Result<()> {
        let tx = self.conn.transaction()?;
        tx.execute(
            "INSERT INTO config (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![keys::CONFIG_JSON, serde_json::to_string(cfg)?],
        )?;
        tx.execute(
            "INSERT INTO config (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![keys::CONFIG_VERSION, cfg.version.to_string()],
        )?;
        let ids: Vec<&str> = cfg.devices.iter().map(|d| d.id.as_str()).collect();
        let ids_json = serde_json::to_string(&ids)?;
        tx.execute(
            "DELETE FROM devices WHERE id NOT IN (SELECT value FROM json_each(?1))",
            [ids_json],
        )?;
        for d in &cfg.devices {
            tx.execute(
                "INSERT INTO devices (id, name, ip, type) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(id) DO UPDATE SET name = excluded.name, ip = excluded.ip,
                                               type = excluded.type",
                params![d.id, d.name, d.ip, d.device_type],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn devices(&self) -> Result<Vec<CachedDevice>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, name, ip, type, status, latency_ms, down_since FROM devices ORDER BY name",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(CachedDevice {
                id: r.get(0)?,
                name: r.get(1)?,
                ip: r.get(2)?,
                device_type: r.get(3)?,
                status: DeviceStatus::parse(&r.get::<_, String>(4)?),
                latency_ms: r.get(5)?,
                down_since: r.get(6)?,
            })
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    pub fn update_device_state(
        &self,
        id: &str,
        status: DeviceStatus,
        latency_ms: Option<u32>,
        down_since: Option<i64>,
    ) -> Result<()> {
        self.conn.execute(
            "UPDATE devices SET status = ?2, latency_ms = ?3, down_since = ?4 WHERE id = ?1",
            params![id, status.as_str(), latency_ms, down_since],
        )?;
        Ok(())
    }

    // ---------- event queue ----------

    pub fn enqueue(&self, ev: &QueuedEvent, now: i64) -> Result<()> {
        self.conn.execute(
            "INSERT OR IGNORE INTO events_queue (id, payload, created_at) VALUES (?1, ?2, ?3)",
            params![ev.id, serde_json::to_string(ev)?, now],
        )?;
        Ok(())
    }

    pub fn unsynced(&self, limit: usize) -> Result<Vec<QueuedEvent>> {
        let mut stmt = self.conn.prepare(
            "SELECT payload FROM events_queue WHERE synced = 0 ORDER BY created_at, rowid LIMIT ?",
        )?;
        let rows = stmt.query_map([i64::try_from(limit)?], |r| r.get::<_, String>(0))?;
        let mut out = Vec::new();
        for payload in rows {
            if let Ok(ev) = serde_json::from_str(&payload?) {
                out.push(ev);
            }
        }
        Ok(out)
    }

    pub fn pending_count(&self) -> Result<i64> {
        Ok(self.conn.query_row(
            "SELECT COUNT(*) FROM events_queue WHERE synced = 0",
            [],
            |r| r.get(0),
        )?)
    }

    pub fn mark_synced(&mut self, ids: &[String]) -> Result<()> {
        let tx = self.conn.transaction()?;
        {
            let mut stmt = tx.prepare("UPDATE events_queue SET synced = 1 WHERE id = ?")?;
            for id in ids {
                stmt.execute([id])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Adds an event to the 7-day log (idempotent by event id).
    pub fn log_event(&self, ev: &QueuedEvent, device_name: &str, ip: &str) -> Result<()> {
        let event = match ev.event {
            crate::model::EventKind::Down => "DOWN",
            crate::model::EventKind::Up => "UP",
            crate::model::EventKind::Unstable => "UNSTABLE",
        };
        self.conn.execute(
            "INSERT OR IGNORE INTO event_log
               (id, device_id, device_name, ip, event, latency_ms, downtime_sec, occurred_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                ev.id,
                ev.device_id,
                device_name,
                ip,
                event,
                ev.latency_ms,
                ev.downtime_sec,
                ev.occurred_at
            ],
        )?;
        Ok(())
    }

    /// Log entries since `since`, newest first.
    pub fn event_log(&self, since: i64, limit: usize) -> Result<Vec<LogEntry>> {
        let mut stmt = self.conn.prepare(
            "SELECT id, device_name, ip, event, latency_ms, downtime_sec, occurred_at
               FROM event_log WHERE occurred_at >= ?1
              ORDER BY occurred_at DESC, rowid DESC LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![since, i64::try_from(limit)?], |r| {
            Ok(LogEntry {
                id: r.get(0)?,
                device_name: r.get(1)?,
                ip: r.get(2)?,
                event: r.get(3)?,
                latency_ms: r.get(4)?,
                downtime_sec: r.get(5)?,
                occurred_at: r.get(6)?,
            })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
    }

    /// Drops log entries older than 7 days.
    pub fn purge_log(&self, now: i64) -> Result<usize> {
        Ok(self.conn.execute(
            "DELETE FROM event_log WHERE occurred_at < ?",
            [now - LOG_RETENTION_MS],
        )?)
    }

    /// Drops queue rows older than the retention window.
    pub fn purge_old(&self, now: i64) -> Result<usize> {
        Ok(self.conn.execute(
            "DELETE FROM events_queue WHERE created_at < ?",
            [now - RETENTION_MS],
        )?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{ConfigDevice, EventKind, Settings};

    fn cfg(version: i64, ids: &[&str]) -> AgentConfig {
        AgentConfig {
            version,
            site_name: Some("Site".into()),
            settings: Settings {
                interval: 30,
                timeout: 1000,
                threshold: 3,
                unstable_window: 5,
                unstable_fails: 2,
            },
            devices: ids
                .iter()
                .map(|id| ConfigDevice {
                    id: (*id).into(),
                    name: format!("dev {id}"),
                    ip: "127.0.0.1".into(),
                    device_type: "server".into(),
                })
                .collect(),
        }
    }

    #[test]
    fn config_replace_keeps_state_of_remaining_devices() {
        let mut db = Db::open_in_memory().unwrap();
        db.save_config(&cfg(1, &["a", "b"])).unwrap();
        db.update_device_state("a", DeviceStatus::Down, None, Some(100))
            .unwrap();
        db.save_config(&cfg(2, &["a", "c"])).unwrap();
        let devices = db.devices().unwrap();
        let ids: Vec<_> = devices.iter().map(|d| d.id.as_str()).collect();
        assert_eq!(ids, ["a", "c"]);
        assert_eq!(devices[0].status, DeviceStatus::Down);
        assert_eq!(devices[0].down_since, Some(100));
        assert_eq!(db.cached_config().unwrap().unwrap().version, 2);
    }

    #[test]
    fn log_keeps_seven_days_newest_first() {
        let db = Db::open_in_memory().unwrap();
        let ev = |id: &str, kind, at| QueuedEvent {
            id: id.into(),
            device_id: "d1".into(),
            event: kind,
            latency_ms: None,
            downtime_sec: if kind == EventKind::Up {
                Some(90)
            } else {
                None
            },
            occurred_at: at,
        };
        let day = 24 * 3600 * 1000;
        let now = 10 * day;
        db.log_event(
            &ev("old", EventKind::Down, now - 8 * day),
            "Router",
            "10.0.0.1",
        )
        .unwrap();
        db.log_event(
            &ev("down", EventKind::Down, now - 2 * day),
            "Router",
            "10.0.0.1",
        )
        .unwrap();
        db.log_event(&ev("up", EventKind::Up, now - day), "Router", "10.0.0.1")
            .unwrap();
        db.log_event(&ev("up", EventKind::Up, now - day), "Router", "10.0.0.1")
            .unwrap();

        let rows = db.event_log(now - LOG_RETENTION_MS, 100).unwrap();
        assert_eq!(
            rows.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(),
            ["up", "down"]
        );
        assert_eq!(rows[0].event, "UP");
        assert_eq!(rows[0].downtime_sec, Some(90));
        assert_eq!(rows[0].device_name, "Router");

        assert_eq!(db.purge_log(now).unwrap(), 1);
        db.reset_all().unwrap();
        assert!(db.event_log(0, 100).unwrap().is_empty());
    }

    #[test]
    fn queue_roundtrip_and_idempotent_enqueue() {
        let mut db = Db::open_in_memory().unwrap();
        let ev = QueuedEvent {
            id: "e1".into(),
            device_id: "a".into(),
            event: EventKind::Down,
            latency_ms: None,
            downtime_sec: None,
            occurred_at: 5,
        };
        db.enqueue(&ev, 10).unwrap();
        db.enqueue(&ev, 11).unwrap();
        assert_eq!(db.pending_count().unwrap(), 1);
        assert_eq!(db.unsynced(500).unwrap(), vec![ev]);
        db.mark_synced(&["e1".into()]).unwrap();
        assert_eq!(db.pending_count().unwrap(), 0);
        assert_eq!(db.purge_old(10 + RETENTION_MS + 1).unwrap(), 1);
    }
}

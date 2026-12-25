//! Shared agent state. `std::sync::Mutex` guards are never held across `.await`.

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, RwLock};

use anyhow::{Result, anyhow};
use serde::Serialize;
use tokio::sync::Notify;

use crate::db::{Db, keys};
use crate::model::{AgentConfig, DeviceStatus};
use crate::pinger::DeviceState;

pub const AGENT_VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Debug, Clone)]
pub struct Credentials {
    pub api_url: String,
    pub token: String,
}

#[derive(Debug, Clone, Default, Serialize)]
pub struct Connection {
    /// Last call to the API succeeded.
    pub api_connected: bool,
    /// The API rejected our token (agent revoked or site deleted).
    pub unauthorized: bool,
    pub last_sync_at: Option<i64>,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DeviceView {
    pub id: String,
    pub name: String,
    pub ip: String,
    #[serde(rename = "type")]
    pub device_type: String,
    pub status: DeviceStatus,
    pub latency_ms: Option<u32>,
}

#[derive(Debug, Clone, Serialize)]
pub struct StatusView {
    pub registered: bool,
    pub version: &'static str,
    pub api_url: Option<String>,
    pub site_id: Option<String>,
    pub site_name: Option<String>,
    pub config_version: Option<i64>,
    pub connection: Connection,
    pub pending_events: i64,
    /// Set after a reset: why this agent must be connected again.
    pub notice: Option<String>,
    /// API URL used before the reset (prefills the connect form).
    pub last_api_url: Option<String>,
    /// The PC shuts down at this time (unix ms) unless someone cancels it.
    pub shutdown_at: Option<i64>,
    pub devices: Vec<DeviceView>,
}

pub struct AgentState {
    db: Mutex<Db>,
    config: RwLock<Option<AgentConfig>>,
    devices: Mutex<HashMap<String, DeviceState>>,
    connection: Mutex<Connection>,
    /// When the API started rejecting our token (cleared by any successful call).
    rejected_since: Mutex<Option<i64>>,
    pub http: reqwest::Client,
    /// Wakes the ping loop when devices/settings change.
    pub config_changed: Notify,
    /// Asks the config loop to fetch now (registration, heartbeat saw a newer version).
    pub config_refresh: Notify,
    /// Wakes the flush loop when new events are queued.
    pub events_queued: Notify,
    /// Wakes all loops after registration.
    pub registered: Notify,
    /// Any device changed status (including silent unknown -> up); prompts an early heartbeat.
    pub status_changed: Notify,
    /// Asks the update loop to check now (the heartbeat saw a forced update waiting).
    pub update_check: Notify,
    /// The dashboard asked this agent to restart.
    pub restart: Notify,
    /// The site's daily shutdown time came: start the countdown.
    pub shutdown: Notify,
    pub shutdown_cancelled: Notify,
    shutdown_at: Mutex<Option<i64>>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    // A panic while holding a lock must not take the agent down; the data is still usable.
    m.lock().unwrap_or_else(std::sync::PoisonError::into_inner)
}

impl AgentState {
    pub fn new(db: Db) -> Result<Self> {
        let config = db.cached_config()?;
        let devices = db
            .devices()?
            .into_iter()
            .map(|d| {
                let st = DeviceState {
                    status: d.status,
                    fails: 0,
                    down_since: d.down_since,
                    latency_ms: d.latency_ms,
                    recent: std::collections::VecDeque::new(),
                };
                (d.id, st)
            })
            .collect();
        let http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .user_agent(concat!("netwatch-agent/", env!("CARGO_PKG_VERSION")))
            .build()?;
        Ok(Self {
            db: Mutex::new(db),
            config: RwLock::new(config),
            devices: Mutex::new(devices),
            connection: Mutex::new(Connection::default()),
            rejected_since: Mutex::new(None),
            http,
            config_changed: Notify::new(),
            config_refresh: Notify::new(),
            events_queued: Notify::new(),
            registered: Notify::new(),
            status_changed: Notify::new(),
            update_check: Notify::new(),
            restart: Notify::new(),
            shutdown: Notify::new(),
            shutdown_cancelled: Notify::new(),
            shutdown_at: Mutex::new(None),
        })
    }

    pub fn shutdown_at(&self) -> Option<i64> {
        *lock(&self.shutdown_at)
    }

    pub fn set_shutdown_at(&self, at: Option<i64>) {
        *lock(&self.shutdown_at) = at;
    }

    pub fn cancel_shutdown(&self) {
        if lock(&self.shutdown_at).take().is_some() {
            println!("shutdown cancelled");
            self.shutdown_cancelled.notify_one();
        }
    }

    /// A restart or an update must not end a countdown someone is looking at.
    pub async fn wait_no_shutdown(&self) {
        while self.shutdown_at().is_some() {
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
    }

    pub fn db(&self) -> MutexGuard<'_, Db> {
        lock(&self.db)
    }

    pub fn config(&self) -> Option<AgentConfig> {
        self.config
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .clone()
    }

    pub fn config_version(&self) -> Option<i64> {
        self.config
            .read()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
            .as_ref()
            .map(|c| c.version)
    }

    pub fn credentials(&self) -> Option<Credentials> {
        let db = self.db();
        let api_url = db.get(keys::API_URL).ok().flatten()?;
        let token = db.get(keys::AGENT_TOKEN).ok().flatten()?;
        Some(Credentials { api_url, token })
    }

    pub fn is_registered(&self) -> bool {
        self.credentials().is_some()
    }

    pub fn save_registration(
        &self,
        api_url: &str,
        agent_id: &str,
        token: &str,
        site_id: &str,
    ) -> Result<()> {
        let db = self.db();
        db.clear_registration()?;
        db.set(keys::API_URL, api_url)?;
        db.set(keys::AGENT_ID, agent_id)?;
        db.set(keys::AGENT_TOKEN, token)?;
        db.set(keys::SITE_ID, site_id)?;
        drop(db);
        *self
            .config
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
        lock(&self.devices).clear();
        *lock(&self.connection) = Connection::default();
        Ok(())
    }

    /// Persists a new config, drops state of removed devices, wakes the ping loop.
    pub fn set_config(&self, cfg: AgentConfig) -> Result<()> {
        self.db().save_config(&cfg)?;
        {
            let mut devices = lock(&self.devices);
            devices.retain(|id, _| cfg.devices.iter().any(|d| &d.id == id));
            for d in &cfg.devices {
                devices.entry(d.id.clone()).or_default();
            }
        }
        *self
            .config
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = Some(cfg);
        self.config_changed.notify_one();
        Ok(())
    }

    /// Feeds one ping round into the state machines; queues an event per transition.
    pub fn apply_ping_results(
        &self,
        results: &HashMap<String, Option<u32>>,
        rules: crate::pinger::Rules,
        now: i64,
    ) {
        let mut queued = false;
        let mut changed = false;
        // Names and IPs for the log, as configured right now.
        let names: HashMap<String, (String, String)> = self
            .config()
            .map(|c| {
                c.devices
                    .into_iter()
                    .map(|d| (d.id, (d.name, d.ip)))
                    .collect()
            })
            .unwrap_or_default();
        let mut devices = lock(&self.devices);
        let db = self.db();
        for (id, result) in results {
            let st = devices.entry(id.clone()).or_default();
            let before = st.status;
            if let Some(tr) = st.apply(*result, rules, now) {
                let ev = tr.into_event(id);
                if let Err(e) = db.enqueue(&ev, now) {
                    eprintln!("failed to queue event: {e:#}");
                }
                let (name, ip) = names
                    .get(id)
                    .map_or(("?", "?"), |(n, i)| (n.as_str(), i.as_str()));
                if let Err(e) = db.log_event(&ev, name, ip) {
                    eprintln!("failed to log event: {e:#}");
                }
                queued = true;
            }
            changed |= st.status != before;
            if st.status != before || st.status == DeviceStatus::Down {
                let _ = db.update_device_state(id, st.status, st.latency_ms, st.down_since);
            }
        }
        if queued {
            self.events_queued.notify_one();
        }
        if changed {
            self.status_changed.notify_one();
        }
    }

    /// The agent window's log: the last 7 days, newest first (at most 2000 rows).
    pub fn event_log(&self, now: i64) -> Vec<crate::model::LogEntry> {
        let db = self.db();
        let _ = db.purge_log(now);
        db.event_log(now - crate::db::LOG_RETENTION_MS, 2000)
            .unwrap_or_default()
    }

    /// Current status of every configured device (for heartbeat and UI).
    pub fn device_views(&self) -> Vec<DeviceView> {
        let Some(cfg) = self.config() else {
            return Vec::new();
        };
        let devices = lock(&self.devices);
        let mut out: Vec<DeviceView> = cfg
            .devices
            .iter()
            .map(|d| {
                let st = devices.get(&d.id).cloned().unwrap_or_default();
                DeviceView {
                    id: d.id.clone(),
                    name: d.name.clone(),
                    ip: d.ip.clone(),
                    device_type: d.device_type.clone(),
                    status: st.status,
                    latency_ms: st.latency_ms,
                }
            })
            .collect();
        out.sort_by_key(|d| d.name.to_lowercase());
        out
    }

    pub fn record_success(&self, now: i64) {
        let mut c = lock(&self.connection);
        *lock(&self.rejected_since) = None;
        c.api_connected = true;
        c.unauthorized = false;
        c.last_sync_at = Some(now);
        c.last_error = None;
    }

    pub fn record_failure(&self, err: &anyhow::Error, unauthorized: bool) {
        let mut c = lock(&self.connection);
        c.api_connected = false;
        c.unauthorized = unauthorized;
        c.last_error = Some(format!("{err:#}"));
    }

    /// Records a rejection; returns how long (ms) the API has been rejecting this agent.
    pub fn rejected_for(&self, now: i64) -> i64 {
        let mut since = lock(&self.rejected_since);
        now - *since.get_or_insert(now)
    }

    /// The site was deleted or this agent disconnected: forget it all so the connect form shows.
    pub fn reset_registration(&self, notice: &str) -> Result<()> {
        let db = self.db();
        let api_url = db.get(keys::API_URL)?;
        db.reset_all()?;
        db.set(keys::RESET_NOTICE, notice)?;
        if let Some(url) = api_url {
            db.set(keys::LAST_API_URL, &url)?;
        }
        drop(db);
        *self
            .config
            .write()
            .unwrap_or_else(std::sync::PoisonError::into_inner) = None;
        lock(&self.devices).clear();
        *lock(&self.connection) = Connection::default();
        *lock(&self.rejected_since) = None;
        self.config_changed.notify_waiters();
        self.cancel_shutdown();
        Ok(())
    }

    pub fn status(&self) -> StatusView {
        let (api_url, site_id, pending, notice, last_api_url) = {
            let db = self.db();
            (
                db.get(keys::API_URL).ok().flatten(),
                db.get(keys::SITE_ID).ok().flatten(),
                db.pending_count().unwrap_or(0),
                db.get(keys::RESET_NOTICE).ok().flatten(),
                db.get(keys::LAST_API_URL).ok().flatten(),
            )
        };
        let token_present = self.credentials().is_some();
        let cfg = self.config();
        StatusView {
            registered: token_present,
            version: AGENT_VERSION,
            api_url,
            site_id,
            site_name: cfg.as_ref().and_then(|c| c.site_name.clone()),
            config_version: cfg.as_ref().map(|c| c.version),
            connection: lock(&self.connection).clone(),
            pending_events: pending,
            devices: self.device_views(),
            notice,
            last_api_url,
            shutdown_at: self.shutdown_at(),
        }
    }
}

pub fn require<T>(v: Option<T>, what: &str) -> Result<T> {
    v.ok_or_else(|| anyhow!("{what} missing"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{EventKind, QueuedEvent};

    #[test]
    fn reset_forgets_registration_devices_and_queue() {
        let state = AgentState::new(Db::open_in_memory().unwrap()).unwrap();
        state
            .save_registration("https://oneping.example", "a1", "a1.secret", "s1")
            .unwrap();
        let ev = QueuedEvent {
            id: "e1".into(),
            device_id: "d".into(),
            event: EventKind::Down,
            latency_ms: None,
            downtime_sec: None,
            occurred_at: 5,
        };
        state.db().enqueue(&ev, 10).unwrap();
        assert!(state.is_registered());

        // Rejections are timed from the first one; a success starts over.
        assert_eq!(state.rejected_for(1_000), 0);
        assert_eq!(state.rejected_for(61_000), 60_000);
        state.record_success(62_000);
        assert_eq!(state.rejected_for(70_000), 0);

        state.reset_registration("gone").unwrap();
        let s = state.status();
        assert!(!s.registered);
        assert_eq!(s.pending_events, 0);
        assert_eq!(s.notice.as_deref(), Some("gone"));
        assert_eq!(s.last_api_url.as_deref(), Some("https://oneping.example"));

        // Registering again clears the notice.
        state
            .save_registration("https://oneping.example", "a2", "a2.secret", "s2")
            .unwrap();
        assert_eq!(state.status().notice, None);
    }
}

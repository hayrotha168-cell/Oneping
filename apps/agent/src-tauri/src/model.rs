//! Types shared by the agent modules; serde shapes match the API contract in packages/shared.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Settings {
    /// Seconds between ping rounds.
    pub interval: u64,
    /// Ping timeout in milliseconds.
    pub timeout: u32,
    /// Consecutive failures before a device is DOWN.
    pub threshold: u32,
    /// Pings looked at for UNSTABLE (API from migration 0014; older cached configs use 5).
    #[serde(default = "default_unstable_window")]
    pub unstable_window: u32,
    /// Failures in that window that make a device UNSTABLE; 0 = off.
    #[serde(default)]
    pub unstable_fails: u32,
}

fn default_unstable_window() -> u32 {
    5
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ConfigDevice {
    pub id: String,
    pub name: String,
    pub ip: String,
    #[serde(rename = "type")]
    pub device_type: String,
}

/// Response of `GET /api/agent/config`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AgentConfig {
    pub version: i64,
    #[serde(default)]
    pub site_name: Option<String>,
    pub settings: Settings,
    pub devices: Vec<ConfigDevice>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DeviceStatus {
    Up,
    Down,
    Unstable,
    Unknown,
}

impl DeviceStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Up => "up",
            Self::Down => "down",
            Self::Unstable => "unstable",
            Self::Unknown => "unknown",
        }
    }

    pub fn parse(s: &str) -> Self {
        match s {
            "up" => Self::Up,
            "down" => Self::Down,
            "unstable" => Self::Unstable,
            _ => Self::Unknown,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CachedDevice {
    pub id: String,
    pub name: String,
    pub ip: String,
    #[serde(rename = "type")]
    pub device_type: String,
    pub status: DeviceStatus,
    pub latency_ms: Option<u32>,
    pub down_since: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum EventKind {
    Down,
    Up,
    Unstable,
}

/// One entry of `POST /api/agent/events`; also the stored queue payload.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct QueuedEvent {
    pub id: String,
    pub device_id: String,
    pub event: EventKind,
    pub latency_ms: Option<u32>,
    pub downtime_sec: Option<i64>,
    pub occurred_at: i64,
}

/// One row of the agent window's 7-day log.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct LogEntry {
    pub id: String,
    pub device_name: String,
    pub ip: String,
    /// "DOWN", "UP" or "UNSTABLE".
    pub event: String,
    pub latency_ms: Option<u32>,
    pub downtime_sec: Option<i64>,
    pub occurred_at: i64,
}

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

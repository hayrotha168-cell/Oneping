//! Ping loop and the per-device up/down state machine.

use std::collections::{HashMap, VecDeque};
use std::net::{IpAddr, ToSocketAddrs};
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::Semaphore;

use crate::model::{DeviceStatus, EventKind, QueuedEvent, now_ms};
use crate::state::AgentState;

pub const MAX_CONCURRENT_PINGS: usize = 64;

/// The site's DOWN / UNSTABLE rules (from the config settings).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rules {
    /// Consecutive failures before DOWN.
    pub threshold: u32,
    /// Pings looked at for UNSTABLE.
    pub window: u32,
    /// Failures in the window that make a device UNSTABLE when it answers again; 0 = off.
    pub unstable_fails: u32,
}

/// In-memory state of one device. `down_since` is persisted so a restart during an outage
/// neither re-alerts DOWN nor loses the downtime.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceState {
    pub status: DeviceStatus,
    pub fails: u32,
    pub down_since: Option<i64>,
    pub latency_ms: Option<u32>,
    /// The last `window` results, oldest first (true = failed).
    pub recent: VecDeque<bool>,
}

impl Default for DeviceState {
    fn default() -> Self {
        Self {
            status: DeviceStatus::Unknown,
            fails: 0,
            down_since: None,
            latency_ms: None,
            recent: VecDeque::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Transition {
    Down {
        at: i64,
    },
    Unstable {
        at: i64,
        latency_ms: u32,
    },
    Up {
        at: i64,
        latency_ms: u32,
        downtime_sec: Option<i64>,
    },
}

impl DeviceState {
    /// Applies one ping result (`Some(rtt)` on success). Returns an event on state change only:
    /// - `fails >= threshold` in a row while not down → DOWN
    /// - first success while down → UP (with downtime since the DOWN)
    /// - a success while up with `unstable_fails`+ failures in the last `window` pings → UNSTABLE
    ///   (checked on a success, so a real outage goes straight to DOWN)
    /// - unstable → UP once the last `window` pings all succeeded
    /// - unknown → up is silent (agent start-up is not a recovery)
    pub fn apply(&mut self, result: Option<u32>, rules: Rules, now: i64) -> Option<Transition> {
        let window = rules.window.max(1) as usize;
        self.recent.push_back(result.is_none());
        while self.recent.len() > window {
            self.recent.pop_front();
        }
        let failed_recently =
            u32::try_from(self.recent.iter().filter(|f| **f).count()).unwrap_or(u32::MAX);
        match result {
            Some(rtt) => {
                self.fails = 0;
                self.latency_ms = Some(rtt);
                match self.status {
                    DeviceStatus::Down => {
                        self.status = DeviceStatus::Up;
                        // A fresh start: the outage's failures do not count towards UNSTABLE.
                        self.recent.clear();
                        let downtime_sec =
                            self.down_since.take().map(|t| ((now - t).max(0)) / 1000);
                        Some(Transition::Up {
                            at: now,
                            latency_ms: rtt,
                            downtime_sec,
                        })
                    }
                    DeviceStatus::Unstable => {
                        if self.recent.len() >= window && failed_recently == 0 {
                            self.status = DeviceStatus::Up;
                            return Some(Transition::Up {
                                at: now,
                                latency_ms: rtt,
                                downtime_sec: None,
                            });
                        }
                        None
                    }
                    DeviceStatus::Up | DeviceStatus::Unknown => {
                        if rules.unstable_fails > 0 && failed_recently >= rules.unstable_fails {
                            self.status = DeviceStatus::Unstable;
                            return Some(Transition::Unstable {
                                at: now,
                                latency_ms: rtt,
                            });
                        }
                        self.status = DeviceStatus::Up;
                        None
                    }
                }
            }
            None => {
                self.fails = self.fails.saturating_add(1);
                self.latency_ms = None;
                if self.status != DeviceStatus::Down && self.fails >= rules.threshold.max(1) {
                    self.status = DeviceStatus::Down;
                    self.down_since = Some(now);
                    return Some(Transition::Down { at: now });
                }
                None
            }
        }
    }
}

impl Transition {
    pub fn into_event(self, device_id: &str) -> QueuedEvent {
        let id = uuid::Uuid::new_v4().to_string();
        match self {
            Self::Down { at } => QueuedEvent {
                id,
                device_id: device_id.into(),
                event: EventKind::Down,
                latency_ms: None,
                downtime_sec: None,
                occurred_at: at,
            },
            Self::Unstable { at, latency_ms } => QueuedEvent {
                id,
                device_id: device_id.into(),
                event: EventKind::Unstable,
                latency_ms: Some(latency_ms),
                downtime_sec: None,
                occurred_at: at,
            },
            Self::Up {
                at,
                latency_ms,
                downtime_sec,
            } => QueuedEvent {
                id,
                device_id: device_id.into(),
                event: EventKind::Up,
                latency_ms: Some(latency_ms),
                downtime_sec,
                occurred_at: at,
            },
        }
    }
}

/// Extra time allowed for a DNS lookup on top of the ping timeout.
const DNS_ALLOWANCE: Duration = Duration::from_secs(5);

/// Device address meaning "this PC's default gateway" (the dashboard's default Gateway device).
const GATEWAY_ADDRESS: &str = "gateway";

/// The PC's current default gateway, preferring IPv4. Read on every ping, so a new router or
/// DHCP lease is followed without changing the device.
pub(crate) fn default_gateway() -> Option<IpAddr> {
    let gw = netdev::get_default_gateway().ok()?;
    gw.ipv4
        .first()
        .map(|a| IpAddr::V4(*a))
        .or_else(|| gw.ipv6.first().map(|a| IpAddr::V6(*a)))
}

/// The address to ping: a literal IP as-is, `gateway` as the PC's default gateway, a host name
/// looked up through Windows DNS (which caches), preferring IPv4. `None` when it does not resolve.
fn resolve(host: &str) -> Option<IpAddr> {
    let host = host.trim().trim_end_matches('.');
    if let Ok(ip) = host.parse::<IpAddr>() {
        return Some(ip);
    }
    if host.eq_ignore_ascii_case(GATEWAY_ADDRESS) {
        return default_gateway();
    }
    let addrs: Vec<IpAddr> = (host, 0).to_socket_addrs().ok()?.map(|a| a.ip()).collect();
    addrs
        .iter()
        .find(|a| a.is_ipv4())
        .or_else(|| addrs.first())
        .copied()
}

/// One ICMP echo to an IP address or host name. `Some(rtt_ms)` on reply, `None` on timeout,
/// unreachable, or a name that does not resolve (all count as a failed ping).
async fn ping_once(host: String, timeout_ms: u32) -> Option<u32> {
    let limit = Duration::from_millis(u64::from(timeout_ms)) + DNS_ALLOWANCE;
    let job = tokio::task::spawn_blocking(move || {
        let addr = resolve(&host)?;
        ping_blocking(addr, timeout_ms)
    });
    tokio::time::timeout(limit, job).await.ok()?.ok().flatten()
}

#[cfg(windows)]
pub(crate) fn ping_blocking(addr: IpAddr, timeout_ms: u32) -> Option<u32> {
    let mut pinger = winping::Pinger::new().ok()?;
    pinger.set_timeout(timeout_ms);
    let mut buf = winping::Buffer::new();
    pinger.send(addr, &mut buf).ok()
}

#[cfg(not(windows))]
pub(crate) fn ping_blocking(_addr: IpAddr, _timeout_ms: u32) -> Option<u32> {
    None
}

/// Pings every configured device once (≤ 64 in flight), applies results, queues events.
pub async fn ping_round(state: &Arc<AgentState>) {
    let Some(cfg) = state.config() else { return };
    let sem = Arc::new(Semaphore::new(MAX_CONCURRENT_PINGS));
    let mut tasks = Vec::with_capacity(cfg.devices.len());
    for d in cfg.devices.iter().cloned() {
        let sem = sem.clone();
        let timeout = cfg.settings.timeout;
        tasks.push(tokio::spawn(async move {
            let _permit = sem.acquire_owned().await.ok()?;
            Some((d.id, ping_once(d.ip, timeout).await))
        }));
    }
    let mut results: HashMap<String, Option<u32>> = HashMap::new();
    for t in tasks {
        if let Ok(Some((id, r))) = t.await {
            results.insert(id, r);
        }
    }
    let rules = Rules {
        threshold: cfg.settings.threshold,
        window: cfg.settings.unstable_window,
        unstable_fails: cfg.settings.unstable_fails,
    };
    state.apply_ping_results(&results, rules, now_ms());
}

pub async fn ping_loop(state: Arc<AgentState>) {
    loop {
        let started = tokio::time::Instant::now();
        ping_round(&state).await;
        let interval = state.config().map_or(30, |c| c.settings.interval.max(1));
        tokio::select! {
            _ = tokio::time::sleep_until(started + Duration::from_secs(interval)) => {}
            _ = state.config_changed.notified() => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const T: Rules = Rules {
        threshold: 3,
        window: 5,
        unstable_fails: 0,
    };
    const U: Rules = Rules {
        threshold: 5,
        window: 5,
        unstable_fails: 2,
    };

    #[test]
    fn goes_down_only_after_threshold_failures() {
        let mut s = DeviceState::default();
        assert_eq!(s.apply(None, T, 1_000), None);
        assert_eq!(s.apply(None, T, 2_000), None);
        assert_eq!(
            s.apply(None, T, 3_000),
            Some(Transition::Down { at: 3_000 })
        );
        assert_eq!(s.status, DeviceStatus::Down);
        // further failures emit nothing
        assert_eq!(s.apply(None, T, 4_000), None);
        assert_eq!(s.apply(None, T, 5_000), None);
    }

    #[test]
    fn success_resets_failure_count() {
        let mut s = DeviceState::default();
        s.apply(None, T, 1);
        s.apply(None, T, 2);
        assert_eq!(s.apply(Some(5), T, 3), None);
        assert_eq!(s.apply(None, T, 4), None);
        assert_eq!(s.apply(None, T, 5), None);
        assert_eq!(s.status, DeviceStatus::Up);
    }

    #[test]
    fn first_success_after_down_emits_up_with_downtime() {
        let mut s = DeviceState::default();
        for t in [0, 1_000, 2_000] {
            s.apply(None, T, t);
        }
        let up = s.apply(Some(7), T, 2_000 + 4_320_000);
        assert_eq!(
            up,
            Some(Transition::Up {
                at: 4_322_000,
                latency_ms: 7,
                downtime_sec: Some(4320)
            })
        );
        assert_eq!(s.down_since, None);
        assert_eq!(s.apply(Some(7), T, 4_330_000), None);
    }

    #[test]
    fn unknown_to_up_is_silent() {
        let mut s = DeviceState::default();
        assert_eq!(s.apply(Some(1), T, 0), None);
        assert_eq!(s.status, DeviceStatus::Up);
    }

    #[test]
    fn restored_down_state_recovers_without_new_down() {
        let mut s = DeviceState {
            status: DeviceStatus::Down,
            fails: 0,
            down_since: Some(10_000),
            latency_ms: None,
            recent: VecDeque::new(),
        };
        assert_eq!(s.apply(None, T, 20_000), None);
        assert_eq!(s.apply(None, T, 30_000), None);
        assert_eq!(s.apply(None, T, 40_000), None);
        assert_eq!(
            s.apply(Some(2), T, 70_000),
            Some(Transition::Up {
                at: 70_000,
                latency_ms: 2,
                downtime_sec: Some(60)
            })
        );
    }

    #[test]
    fn threshold_zero_behaves_like_one() {
        let mut s = DeviceState::default();
        let zero = Rules { threshold: 0, ..T };
        assert_eq!(s.apply(None, zero, 1), Some(Transition::Down { at: 1 }));
    }

    #[test]
    fn two_of_five_lost_then_answer_is_unstable() {
        let mut s = DeviceState::default();
        for t in 0..3 {
            assert_eq!(s.apply(Some(1), U, t), None);
        }
        assert_eq!(s.apply(None, U, 3), None);
        assert_eq!(s.apply(None, U, 4), None);
        assert_eq!(
            s.apply(Some(9), U, 5),
            Some(Transition::Unstable {
                at: 5,
                latency_ms: 9
            })
        );
        assert_eq!(s.status, DeviceStatus::Unstable);
        // stays unstable until the last 5 pings all answered (the one at 5 counts)
        for t in 6..9 {
            assert_eq!(s.apply(Some(1), U, t), None);
        }
        assert_eq!(
            s.apply(Some(1), U, 9),
            Some(Transition::Up {
                at: 9,
                latency_ms: 1,
                downtime_sec: None
            })
        );
    }

    #[test]
    fn one_lost_ping_is_not_unstable() {
        let mut s = DeviceState::default();
        s.apply(Some(1), U, 0);
        s.apply(None, U, 1);
        assert_eq!(s.apply(Some(1), U, 2), None);
        assert_eq!(s.status, DeviceStatus::Up);
    }

    #[test]
    fn outage_goes_straight_to_down_and_recovery_is_clean() {
        let mut s = DeviceState::default();
        s.apply(Some(1), U, 0);
        for t in 1..5 {
            assert_eq!(s.apply(None, U, t * 1000), None);
        }
        assert_eq!(s.apply(None, U, 5000), Some(Transition::Down { at: 5000 }));
        assert_eq!(
            s.apply(Some(2), U, 65_000),
            Some(Transition::Up {
                at: 65_000,
                latency_ms: 2,
                downtime_sec: Some(60)
            })
        );
        // the outage's failures do not make it UNSTABLE afterwards
        assert_eq!(s.apply(Some(2), U, 66_000), None);
        assert_eq!(s.status, DeviceStatus::Up);
    }

    #[test]
    fn unstable_can_still_go_down() {
        let mut s = DeviceState::default();
        for r in [Some(1), None, None, Some(1)] {
            s.apply(r, U, 0);
        }
        assert_eq!(s.status, DeviceStatus::Unstable);
        for _ in 0..4 {
            assert_eq!(s.apply(None, U, 1), None);
        }
        assert_eq!(s.apply(None, U, 2), Some(Transition::Down { at: 2 }));
    }

    #[test]
    fn events_have_uuid_ids_and_api_shape() {
        let ev = Transition::Up {
            at: 9,
            latency_ms: 4,
            downtime_sec: Some(60),
        }
        .into_event("dev");
        assert!(uuid::Uuid::parse_str(&ev.id).is_ok());
        let json = serde_json::to_value(&ev).unwrap();
        assert_eq!(json["event"], "UP");
        assert_eq!(json["device_id"], "dev");
        assert_eq!(json["downtime_sec"], 60);
    }

    #[test]
    fn resolves_ips_and_names() {
        assert_eq!(resolve("10.0.0.1"), Some("10.0.0.1".parse().unwrap()));
        assert_eq!(resolve(" ::1 "), Some("::1".parse().unwrap()));
        assert!(resolve("localhost").is_some_and(|a| a.is_loopback()));
        assert!(resolve("localhost.").is_some());
        assert_eq!(resolve("no-such-host.invalid"), None);
    }

    #[test]
    fn gateway_is_the_default_gateway() {
        // Machines without a network have no gateway; then it must not fall back to DNS.
        assert_eq!(resolve("gateway"), default_gateway());
        assert_eq!(resolve("GATEWAY"), default_gateway());
        println!("default gateway: {:?}", default_gateway());
    }

    #[tokio::test]
    async fn loopback_answers_ping() {
        if cfg!(windows) {
            assert!(ping_once("127.0.0.1".into(), 1000).await.is_some());
            assert!(ping_once("localhost".into(), 1000).await.is_some());
            assert!(
                ping_once("no-such-host.invalid".into(), 1000)
                    .await
                    .is_none()
            );
        }
    }
}

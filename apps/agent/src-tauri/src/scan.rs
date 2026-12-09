//! Network scan requested from the dashboard (Devices → Scan network): finds the hosts on the
//! site's LAN with their name, MAC address and open ports, and reports them to the API.
//!
//! Only private IPv4 ranges (10/8, 172.16/12, 192.168/16) of at most 1024 addresses are scanned;
//! the API enforces the same rules.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use anyhow::{Context, Result, anyhow, bail};
use serde::{Deserialize, Serialize};
use serde_json::json;
use tokio::sync::Semaphore;

use crate::state::AgentState;

pub const MAX_ADDRESSES: u32 = 1024;
/// TCP ports checked on every host found (same list as `SCAN_PORTS` in packages/shared).
pub const PORTS: [u16; 15] = [
    21, 22, 23, 53, 80, 443, 445, 554, 3389, 8000, 8080, 8291, 8443, 9100, 37777,
];
const PING_TIMEOUT_MS: u32 = 800;
const PORT_TIMEOUT: Duration = Duration::from_millis(500);
const NAME_TIMEOUT: Duration = Duration::from_secs(2);
const PING_PARALLEL: usize = 64;
const PORT_PARALLEL: usize = 128;

/// One scan at a time per agent.
static SCANNING: AtomicBool = AtomicBool::new(false);

#[derive(Debug, Clone, Deserialize)]
pub struct ScanRequest {
    pub id: String,
    pub range: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Host {
    pub ip: String,
    pub name: Option<String>,
    pub mac: Option<String>,
    pub latency_ms: Option<u32>,
    pub ports: Vec<u16>,
    pub is_gateway: bool,
}

/// An inclusive range of IPv4 addresses, as u32.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Range {
    pub first: u32,
    pub last: u32,
}

impl Range {
    pub fn count(&self) -> u32 {
        self.last - self.first + 1
    }

    pub fn contains(&self, ip: u32) -> bool {
        (self.first..=self.last).contains(&ip)
    }

    pub fn label(&self) -> String {
        format!(
            "{}-{}",
            Ipv4Addr::from(self.first),
            Ipv4Addr::from(self.last)
        )
    }
}

pub fn is_private(ip: u32) -> bool {
    let o = Ipv4Addr::from(ip).octets();
    o[0] == 10 || (o[0] == 172 && (16..=31).contains(&o[1])) || (o[0] == 192 && o[1] == 168)
}

/// A CIDR block without its network and broadcast addresses (except /31 and /32).
fn cidr_range(ip: u32, prefix: u8) -> Result<Range> {
    if prefix > 32 {
        bail!("invalid prefix /{prefix}");
    }
    let size: u64 = 1 << (32 - u32::from(prefix));
    let net = (u64::from(ip) / size) * size;
    let (first, last) = if size > 2 {
        (net + 1, net + size - 2)
    } else {
        (net, net + size - 1)
    };
    Ok(Range {
        first: u32::try_from(first)?,
        last: u32::try_from(last)?,
    })
}

fn checked(r: Range) -> Result<Range> {
    if r.last < r.first {
        bail!("the range ends before it starts");
    }
    if r.count() > MAX_ADDRESSES {
        bail!("at most {MAX_ADDRESSES} addresses per scan");
    }
    if !is_private(r.first) || !is_private(r.last) {
        bail!("only private addresses can be scanned");
    }
    Ok(r)
}

/// Reads "192.168.1.0/24", "192.168.1.10-192.168.1.50", "192.168.1.10-50" or one address.
pub fn parse_range(input: &str) -> Result<Range> {
    let s = input.trim();
    let ip = |t: &str| -> Result<u32> {
        Ok(u32::from(
            t.trim()
                .parse::<Ipv4Addr>()
                .with_context(|| format!("not an IPv4 address: {t}"))?,
        ))
    };
    let r = if let Some((addr, prefix)) = s.split_once('/') {
        cidr_range(ip(addr)?, prefix.trim().parse().context("invalid prefix")?)?
    } else if let Some((a, b)) = s.split_once('-') {
        let first = ip(a)?;
        let b = b.trim();
        let last = if !b.contains('.') {
            let v: u32 = b.parse().context("invalid range end")?;
            if v > 255 {
                bail!("invalid range end");
            }
            (first & 0xFFFF_FF00) | v
        } else {
            ip(b)?
        };
        Range { first, last }
    } else {
        let one = ip(s)?;
        Range {
            first: one,
            last: one,
        }
    };
    checked(r)
}

/// The agent PC's own network (from its default interface); a block bigger than /22 is cut to
/// the /24 around the PC's address.
pub fn auto_range() -> Result<Range> {
    let iface =
        netdev::get_default_interface().map_err(|e| anyhow!("no network interface: {e}"))?;
    let net = iface
        .ipv4
        .iter()
        .find(|n| is_private(u32::from(n.addr())))
        .ok_or_else(|| anyhow!("this PC has no private IPv4 address"))?;
    let ip = u32::from(net.addr());
    let prefix = if net.prefix_len() < 22 {
        24
    } else {
        net.prefix_len()
    };
    checked(cidr_range(ip, prefix)?)
}

/// "192.168.1.0/24" style label for a whole block, else "first-last".
fn network_label(r: Range) -> String {
    for prefix in 22..=30u8 {
        if let Ok(c) = cidr_range(r.first, prefix)
            && c == r
        {
            let size: u32 = 1 << (32 - u32::from(prefix));
            return format!("{}/{prefix}", Ipv4Addr::from(r.first & !(size - 1)));
        }
    }
    r.label()
}

/// IPv4 → MAC from the PC's ARP table (`arp -a`), skipping broadcast and multicast entries.
fn arp_table() -> HashMap<u32, String> {
    let mut cmd = std::process::Command::new("arp");
    cmd.arg("-a");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let Ok(out) = cmd.output() else {
        return HashMap::new();
    };
    parse_arp(&String::from_utf8_lossy(&out.stdout))
}

pub fn parse_arp(text: &str) -> HashMap<u32, String> {
    let mut map = HashMap::new();
    for line in text.lines() {
        let mut cols = line.split_whitespace();
        let (Some(ip), Some(mac)) = (cols.next(), cols.next()) else {
            continue;
        };
        let Ok(ip) = ip.parse::<Ipv4Addr>() else {
            continue;
        };
        let mac = mac.replace('-', ":").to_ascii_lowercase();
        let bytes: Vec<&str> = mac.split(':').collect();
        let valid = bytes.len() == 6
            && bytes
                .iter()
                .all(|b| b.len() == 2 && u8::from_str_radix(b, 16).is_ok());
        let broadcast = mac == "ff:ff:ff:ff:ff:ff";
        let multicast = bytes
            .first()
            .and_then(|b| u8::from_str_radix(b, 16).ok())
            .is_some_and(|b| b & 1 == 1);
        if valid && !broadcast && !multicast {
            map.insert(u32::from(ip), mac);
        }
    }
    map
}

async fn ping_all(range: Range) -> HashMap<u32, u32> {
    let sem = Arc::new(Semaphore::new(PING_PARALLEL));
    let mut jobs = Vec::new();
    for ip in range.first..=range.last {
        let sem = sem.clone();
        jobs.push(tokio::spawn(async move {
            let _permit = sem.acquire_owned().await.ok()?;
            let rtt = tokio::task::spawn_blocking(move || {
                crate::pinger::ping_blocking(IpAddr::V4(Ipv4Addr::from(ip)), PING_TIMEOUT_MS)
            })
            .await
            .ok()
            .flatten()?;
            Some((ip, rtt))
        }));
    }
    let mut found = HashMap::new();
    for job in jobs {
        if let Ok(Some((ip, rtt))) = job.await {
            found.insert(ip, rtt);
        }
    }
    found
}

/// Open TCP ports for each host (a refused or timed-out connect counts as closed).
async fn open_ports(hosts: &[u32]) -> HashMap<u32, Vec<u16>> {
    let sem = Arc::new(Semaphore::new(PORT_PARALLEL));
    let mut jobs = Vec::new();
    for &ip in hosts {
        for port in PORTS {
            let sem = sem.clone();
            jobs.push(tokio::spawn(async move {
                let _permit = sem.acquire_owned().await.ok()?;
                let addr = SocketAddr::new(IpAddr::V4(Ipv4Addr::from(ip)), port);
                let ok = matches!(
                    tokio::time::timeout(PORT_TIMEOUT, tokio::net::TcpStream::connect(addr)).await,
                    Ok(Ok(_))
                );
                ok.then_some((ip, port))
            }));
        }
    }
    let mut open: HashMap<u32, Vec<u16>> = HashMap::new();
    for job in jobs {
        if let Ok(Some((ip, port))) = job.await {
            open.entry(ip).or_default().push(port);
        }
    }
    for ports in open.values_mut() {
        ports.sort_unstable();
    }
    open
}

/// Reverse DNS / NetBIOS name through Windows; `None` when it only gives the address back.
async fn host_name(ip: u32) -> Option<String> {
    let addr = IpAddr::V4(Ipv4Addr::from(ip));
    let job = tokio::task::spawn_blocking(move || dns_lookup::lookup_addr(&addr).ok());
    let name = tokio::time::timeout(NAME_TIMEOUT, job).await.ok()?.ok()??;
    let name = name.trim().trim_end_matches('.').to_string();
    (!name.is_empty() && name.parse::<IpAddr>().is_err()).then_some(name)
}

/// Scans `range` (or the PC's own network): ping sweep, then the ARP table adds hosts that block
/// ping, then ports and names for every host found.
pub async fn scan(range: Option<&str>) -> Result<(String, Vec<Host>)> {
    let r = match range {
        Some(s) if !s.trim().is_empty() => parse_range(s)?,
        _ => auto_range()?,
    };
    let network = network_label(r);
    let pinged = ping_all(r).await;
    let arp = tokio::task::spawn_blocking(arp_table)
        .await
        .unwrap_or_default();
    let gateway = crate::pinger::default_gateway().and_then(|g| match g {
        IpAddr::V4(v4) => Some(u32::from(v4)),
        IpAddr::V6(_) => None,
    });

    let mut alive: HashSet<u32> = pinged.keys().copied().collect();
    alive.extend(arp.keys().copied().filter(|ip| r.contains(*ip)));
    let mut ips: Vec<u32> = alive.into_iter().collect();
    ips.sort_unstable();

    let ports = open_ports(&ips).await;
    let mut names = BTreeMap::new();
    let sem = Arc::new(Semaphore::new(PING_PARALLEL));
    let mut jobs = Vec::new();
    for &ip in &ips {
        let sem = sem.clone();
        jobs.push(tokio::spawn(async move {
            let _permit = sem.acquire_owned().await.ok()?;
            Some((ip, host_name(ip).await))
        }));
    }
    for job in jobs {
        if let Ok(Some((ip, name))) = job.await {
            names.insert(ip, name);
        }
    }

    let hosts = ips
        .iter()
        .map(|&ip| Host {
            ip: Ipv4Addr::from(ip).to_string(),
            name: names.get(&ip).cloned().flatten(),
            mac: arp.get(&ip).cloned(),
            latency_ms: pinged.get(&ip).copied(),
            ports: ports.get(&ip).cloned().unwrap_or_default(),
            is_gateway: gateway == Some(ip),
        })
        .collect();
    Ok((network, hosts))
}

async fn report(state: &AgentState, id: &str, body: serde_json::Value) -> Result<()> {
    let creds = state
        .credentials()
        .ok_or_else(|| anyhow!("not registered"))?;
    let res = state
        .http
        .post(format!(
            "{}/api/agent/scans/{id}",
            creds.api_url.trim_end_matches('/')
        ))
        .bearer_auth(&creds.token)
        .json(&body)
        .send()
        .await?;
    if !res.status().is_success() {
        bail!("scan report rejected: HTTP {}", res.status());
    }
    Ok(())
}

async fn run(state: &AgentState, req: &ScanRequest) -> Result<()> {
    let network = match req.range.as_deref() {
        Some(s) if !s.trim().is_empty() => parse_range(s).map(network_label),
        _ => auto_range().map(network_label),
    };
    let network = match network {
        Ok(n) => n,
        Err(e) => {
            return report(
                state,
                &req.id,
                json!({ "status": "failed", "error": e.to_string() }),
            )
            .await;
        }
    };
    // A refused "running" means the scan was cancelled or expired: stop.
    report(
        state,
        &req.id,
        json!({ "status": "running", "network": network }),
    )
    .await?;
    let body = match scan(req.range.as_deref()).await {
        Ok((network, hosts)) => json!({ "status": "done", "network": network, "hosts": hosts }),
        Err(e) => json!({ "status": "failed", "error": e.to_string() }),
    };
    report(state, &req.id, body).await
}

/// Starts the scan in the background unless one is already running.
pub fn start(state: Arc<AgentState>, req: ScanRequest) {
    if SCANNING.swap(true, Ordering::SeqCst) {
        return;
    }
    tokio::spawn(async move {
        if let Err(e) = run(&state, &req).await {
            eprintln!("scan {} failed: {e}", req.id);
        }
        SCANNING.store(false, Ordering::SeqCst);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ranges_like_the_api() {
        let r = parse_range("192.168.1.77/24").unwrap();
        assert_eq!(
            (r.label(), r.count()),
            ("192.168.1.1-192.168.1.254".to_string(), 254)
        );
        assert_eq!(network_label(r), "192.168.1.0/24");
        assert_eq!(parse_range("192.168.1.10-50").unwrap().count(), 41);
        assert_eq!(parse_range("10.0.0.250-10.0.1.5").unwrap().count(), 12);
        assert_eq!(parse_range("172.16.0.0/22").unwrap().count(), 1022);
        assert_eq!(parse_range("10.1.2.3").unwrap().count(), 1);
        assert!(parse_range("10.0.0.0/21").is_err());
        assert!(parse_range("8.8.8.0/24").is_err());
        assert!(parse_range("172.32.0.0/24").is_err());
        assert!(parse_range("192.168.1.50-10").is_err());
        assert!(parse_range("google.com").is_err());
    }

    #[test]
    fn reads_the_windows_arp_table() {
        let text = "\nInterface: 10.0.0.23 --- 0x9\n  Internet Address      Physical Address      Type\n  10.0.0.1              4c-5e-0c-11-22-33     dynamic\n  10.0.0.255            ff-ff-ff-ff-ff-ff     static\n  224.0.0.22            01-00-5e-00-00-16     static\n";
        let map = parse_arp(text);
        assert_eq!(map.len(), 1);
        assert_eq!(
            map.get(&u32::from(Ipv4Addr::new(10, 0, 0, 1)))
                .map(String::as_str),
            Some("4c:5e:0c:11:22:33")
        );
    }

    #[test]
    fn finds_this_pcs_network() {
        // Needs a private IPv4 address on the default interface, like every site PC.
        let r = auto_range().unwrap();
        println!("auto range: {} ({} addresses)", network_label(r), r.count());
        assert!(r.count() <= MAX_ADDRESSES);
    }
}

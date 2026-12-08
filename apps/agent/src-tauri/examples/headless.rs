//! Runs the agent core without the UI, for testing against a local API.
//!
//!   cargo run --example headless -- --api http://localhost:8787 --key DEMO-SITE-0000-0001 --data ./tmp-agent
//!
//! Prints a status line every 10 s. Registration is skipped when the data dir is already registered.

use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;

use netwatch_agent_lib::db::Db;
use netwatch_agent_lib::state::AgentState;
use netwatch_agent_lib::sync;

fn arg(name: &str) -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    args.iter()
        .position(|a| a == name)
        .and_then(|i| args.get(i + 1).cloned())
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let data = PathBuf::from(arg("--data").unwrap_or_else(|| "./tmp-agent".into()));
    let state = Arc::new(AgentState::new(Db::open(&data.join("agent.db"))?)?);
    if !state.is_registered() {
        let api = arg("--api").unwrap_or_else(|| "http://localhost:8787".into());
        let key = arg("--key").ok_or_else(|| anyhow::anyhow!("--key is required on first run"))?;
        sync::register(&state, &api, &key).await?;
        println!("registered");
    }
    let printer = state.clone();
    tokio::spawn(async move {
        loop {
            let s = printer.status();
            let devices: Vec<String> = s
                .devices
                .iter()
                .map(|d| format!("{}={}", d.ip, d.status.as_str()))
                .collect();
            println!(
                "[{}] v{:?} api={} pending={} err={:?} {}",
                netwatch_agent_lib::model::now_ms(),
                s.config_version,
                s.connection.api_connected,
                s.pending_events,
                s.connection.last_error,
                devices.join(" ")
            );
            tokio::time::sleep(Duration::from_secs(10)).await;
        }
    });
    sync::run_loops(state).await;
    Ok(())
}

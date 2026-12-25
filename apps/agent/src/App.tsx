import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { DISPLAY_TIME_ZONE } from '@netwatch/shared';
import type { LogEntry, StatusView } from './types';
import { ShutdownPopup } from './ShutdownPopup';
import { UpdatePopup } from './UpdatePopup';
import './app.css';

const timeFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: DISPLAY_TIME_ZONE,
  dateStyle: 'medium',
  timeStyle: 'medium',
});

export function App() {
  const [status, setStatus] = useState<StatusView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const poll = () => {
      invoke<StatusView>('get_status')
        .then((s) => {
          if (cancelled) return;
          setStatus(s);
          setLoadError(null);
        })
        .catch((e: unknown) => {
          if (!cancelled) setLoadError(String(e));
        });
    };
    poll();
    const t = window.setInterval(poll, 2000);
    return () => {
      cancelled = true;
      window.clearInterval(t);
    };
  }, []);

  if (!status) {
    return <main className="center">{loadError ?? 'Loading…'}</main>;
  }
  return status.registered ? (
    <>
      <StatusScreen status={status} />
      <UpdatePopup />
      {status.shutdown_at !== null && <ShutdownPopup at={status.shutdown_at} />}
    </>
  ) : (
    <RegisterScreen status={status} onRegistered={setStatus} />
  );
}

function RegisterScreen({
  status,
  onRegistered,
}: {
  status: StatusView;
  onRegistered: (s: StatusView) => void;
}) {
  const [apiUrl, setApiUrl] = useState(status.last_api_url ?? '');
  const [installKey, setInstallKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    invoke<string>('default_api_url')
      .then((url) => setApiUrl((cur) => cur || url))
      .catch(() => undefined);
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      onRegistered(await invoke<StatusView>('register', { apiUrl, installKey }));
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="register">
      <img src="/logo-mark.png" alt="" className="brand-mark brand-mark-lg" />
      <h1>OnePing Agent</h1>
      <p className="muted">Connect this PC to your OnePing dashboard.</p>
      {status.notice && <p className="notice">{status.notice}</p>}
      <form onSubmit={submit}>
        <label>
          API URL
          <input value={apiUrl} onChange={(e) => setApiUrl(e.target.value)} required />
        </label>
        <label>
          Install key
          <input
            value={installKey}
            onChange={(e) => setInstallKey(e.target.value.toUpperCase())}
            placeholder="XXXX-XXXX-XXXX-XXXX"
            autoFocus
            required
          />
        </label>
        {error && <p className="error">{error}</p>}
        <button type="submit" disabled={busy}>
          {busy ? 'Registering…' : 'Register'}
        </button>
      </form>
    </main>
  );
}

function StatusScreen({ status }: { status: StatusView }) {
  const [tab, setTab] = useState<'devices' | 'log'>('devices');
  const c = status.connection;
  const up = status.devices.filter((d) => d.status === 'up').length;
  const down = status.devices.filter((d) => d.status === 'down').length;
  const unstable = status.devices.filter((d) => d.status === 'unstable').length;
  const conn = c.unauthorized
    ? { cls: 'down', text: 'Rejected — re-register this agent' }
    : c.api_connected
      ? { cls: 'up', text: 'Connected' }
      : { cls: 'down', text: 'Offline — monitoring continues, events are queued' };

  return (
    <main className="status">
      <header>
        <img src="/logo-mark.png" alt="" className="brand-mark" />
        <div className="grow">
          <h1>{status.site_name ?? 'OnePing Agent'}</h1>
          <p className="muted">{status.api_url}</p>
        </div>
        <span className="muted">v{status.version}</span>
      </header>

      <section className="cards">
        <Card label="API">
          <span className={`dot ${conn.cls}`} /> {conn.text}
        </Card>
        <Card label="Last sync">
          {c.last_sync_at ? timeFmt.format(new Date(c.last_sync_at)) : '—'}
        </Card>
        <Card label="Pending events">{status.pending_events}</Card>
        <Card label="Devices">
          {up} up · {down} down{unstable > 0 && ` · ${unstable} unstable`} · {status.devices.length}{' '}
          total
        </Card>
      </section>
      {c.last_error && !c.api_connected && <p className="error">{c.last_error}</p>}

      <div className="tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'devices'}
          className={tab === 'devices' ? 'active' : ''}
          onClick={() => setTab('devices')}
        >
          Devices
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'log'}
          className={tab === 'log' ? 'active' : ''}
          onClick={() => setTab('log')}
        >
          Log (7 days)
        </button>
      </div>

      {tab === 'log' ? (
        <EventLog />
      ) : (
        <table>
          <thead>
            <tr>
              <th />
              <th>Name</th>
              <th>IP</th>
              <th>Type</th>
              <th className="num">Latency</th>
            </tr>
          </thead>
          <tbody>
            {status.devices.map((d) => (
              <tr key={d.id}>
                <td>
                  <span className={`dot ${d.status}`} title={d.status} />
                </td>
                <td>{d.name}</td>
                <td className="mono">{d.ip}</td>
                <td>{d.type}</td>
                <td className="num">{d.latency_ms != null ? `${d.latency_ms} ms` : '—'}</td>
              </tr>
            ))}
            {status.devices.length === 0 && (
              <tr>
                <td colSpan={5} className="muted center">
                  No devices yet. Add them in the dashboard.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </main>
  );
}

/** "1 h 5 min", "45 s". */
function formatDuration(sec: number): string {
  if (sec < 60) return `${sec} s`;
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return [d && `${d} d`, h && `${h} h`, m && `${m} min`].filter(Boolean).join(' ');
}

/** Device DOWN/UP/UNSTABLE events of the last 7 days, kept on this PC (refreshes every 5 s). */
function EventLog() {
  const [rows, setRows] = useState<LogEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'all' | 'DOWN' | 'UP' | 'UNSTABLE'>('all');

  useEffect(() => {
    let cancelled = false;
    const load = () => {
      invoke<LogEntry[]>('get_log')
        .then((r) => {
          if (!cancelled) {
            setRows(r);
            setError(null);
          }
        })
        .catch((e: unknown) => !cancelled && setError(String(e)));
    };
    load();
    const t = window.setInterval(load, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(t);
    };
  }, []);

  if (error) return <p className="error">{error}</p>;
  if (!rows) return <p className="muted">Loading…</p>;
  const shown = filter === 'all' ? rows : rows.filter((r) => r.event === filter);
  const downs = rows.filter((r) => r.event === 'DOWN').length;

  return (
    <>
      <div className="log-bar">
        <span className="muted">
          {rows.length} events · {downs} down · kept on this PC for 7 days
        </span>
        <select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}>
          <option value="all">All events</option>
          <option value="DOWN">Down only</option>
          <option value="UP">Up only</option>
          <option value="UNSTABLE">Unstable only</option>
        </select>
      </div>
      <table>
        <thead>
          <tr>
            <th />
            <th>Time</th>
            <th>Device</th>
            <th>IP</th>
            <th>Event</th>
            <th className="num">Downtime</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((r) => (
            <tr key={r.id}>
              <td>
                <span className={`dot ${r.event.toLowerCase()}`} />
              </td>
              <td className="mono nowrap">{timeFmt.format(new Date(r.occurred_at))}</td>
              <td>{r.device_name}</td>
              <td className="mono">{r.ip}</td>
              <td className={`ev-${r.event.toLowerCase()}`}>{r.event}</td>
              <td className="num">
                {r.downtime_sec != null ? formatDuration(r.downtime_sec) : ''}
              </td>
            </tr>
          ))}
          {shown.length === 0 && (
            <tr>
              <td colSpan={6} className="muted center">
                No events in the last 7 days.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </>
  );
}

function Card({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="card">
      <div className="label">{label}</div>
      <div>{children}</div>
    </div>
  );
}

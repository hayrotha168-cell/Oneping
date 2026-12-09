import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { DISPLAY_TIME_ZONE } from '@netwatch/shared';
import type { StatusView } from './types';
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
  const c = status.connection;
  const up = status.devices.filter((d) => d.status === 'up').length;
  const down = status.devices.filter((d) => d.status === 'down').length;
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
          {up} up · {down} down · {status.devices.length} total
        </Card>
      </section>
      {c.last_error && !c.api_connected && <p className="error">{c.last_error}</p>}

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
    </main>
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

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

interface UpdateInfo {
  version: string;
  current_version: string;
  notes: string | null;
}

/**
 * Shown when a company owner approved an update for this site. Nothing is installed until
 * someone at this PC clicks "Install now"; "Later" hides it for a few hours.
 */
export function UpdatePopup() {
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    invoke<UpdateInfo | null>('get_update')
      .then((u) => u && setUpdate(u))
      .catch(() => undefined);
    const off = listen<UpdateInfo>('update-available', (e) => {
      setUpdate(e.payload);
      setError(null);
    });
    return () => {
      void off.then((f) => f());
    };
  }, []);

  if (!update) return null;

  async function install() {
    setInstalling(true);
    setError(null);
    try {
      await invoke('install_update'); // restarts the app on success
    } catch (e) {
      setError(String(e));
      setInstalling(false);
    }
  }

  function later() {
    void invoke('snooze_update').catch(() => undefined);
    setUpdate(null);
  }

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="update-title">
      <div className="popup">
        <div className="label">Update available</div>
        <h2 id="update-title">OnePing Agent v{update.version}</h2>
        <p className="muted">
          You have v{update.current_version}. Your company approved this update. Monitoring pauses
          for a few seconds while it installs, then the agent restarts by itself.
        </p>
        {update.notes && <p className="notes">{update.notes}</p>}
        {error && <p className="error">{error}</p>}
        <div className="actions">
          <button type="button" className="secondary" onClick={later} disabled={installing}>
            Later
          </button>
          <button type="button" onClick={() => void install()} disabled={installing} autoFocus>
            {installing ? 'Installing…' : 'Install now'}
          </button>
        </div>
      </div>
    </div>
  );
}

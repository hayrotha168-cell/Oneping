import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';

/**
 * Countdown before the site's daily shutdown. Cancel skips it until the next day. The button has no
 * autofocus: the window opens over someone's work, and a stray Enter must not cancel.
 */
export function ShutdownPopup({ at }: { at: number }) {
  const [now, setNow] = useState(() => Date.now());
  const [cancelled, setCancelled] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, []);

  if (cancelled === at) return null;

  async function cancel() {
    try {
      await invoke('cancel_shutdown');
      setCancelled(at);
    } catch (e) {
      setError(String(e));
    }
  }

  const left = Math.max(0, Math.ceil((at - now) / 1000));
  const clock = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
  return (
    <div className="overlay" role="alertdialog" aria-modal="true" aria-labelledby="shutdown-title">
      <div className="popup">
        <div className="label">Auto shutdown</div>
        <h2 id="shutdown-title">This PC shuts down in {clock}</h2>
        <p lang="km">កុំព្យូទ័រនេះនឹងបិទបន្តិចទៀត។ សូមរក្សាទុកការងាររបស់អ្នក។</p>
        <p className="muted">
          Save your work now: open programs will be closed. Cancel keeps the PC on today; it will
          ask again tomorrow.
        </p>
        {error && <p className="error">{error}</p>}
        <div className="actions">
          <button type="button" onClick={() => void cancel()}>
            Cancel shutdown / បោះបង់
          </button>
        </div>
      </div>
    </div>
  );
}

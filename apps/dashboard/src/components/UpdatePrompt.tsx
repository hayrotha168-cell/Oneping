import { useEffect, useState } from 'react';
import { Button } from './ui';
import { t } from '../lib/i18n';

const CHECK_EVERY_MS = 5 * 60 * 1000;
/** "Later" hides the prompt for this long before asking again. */
const SNOOZE_MS = 30 * 60 * 1000;

async function deployedBuild(): Promise<string | null> {
  try {
    const res = await fetch('/version.json', { cache: 'no-store' });
    if (!res.ok) return null;
    const body = (await res.json()) as { build?: unknown };
    return typeof body.build === 'string' ? body.build : null;
  } catch {
    return null;
  }
}

/**
 * After a deploy, people who still have the old dashboard open see "New version available".
 * Checks every 5 minutes and whenever the tab becomes visible again.
 */
export function UpdatePrompt() {
  const [available, setAvailable] = useState(false);
  const [snoozedUntil, setSnoozedUntil] = useState(0);

  useEffect(() => {
    if (__BUILD_ID__ === 'dev') return;
    let stopped = false;
    const check = async () => {
      const build = await deployedBuild();
      if (!stopped && build && build !== __BUILD_ID__) setAvailable(true);
    };
    const onVisible = () => document.visibilityState === 'visible' && void check();
    const timer = window.setInterval(() => void check(), CHECK_EVERY_MS);
    document.addEventListener('visibilitychange', onVisible);
    void check();
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!snoozedUntil) return;
    const id = window.setTimeout(() => setNow(Date.now()), snoozedUntil - Date.now() + 100);
    return () => window.clearTimeout(id);
  }, [snoozedUntil]);

  if (!available || now < snoozedUntil) return null;
  return (
    <div
      role="alertdialog"
      aria-labelledby="update-title"
      className="animate-pop fixed right-4 bottom-4 z-[2000] w-[min(360px,calc(100vw-2rem))] rounded-xl border border-black/15 bg-white p-4 shadow-[0_12px_48px_rgb(0_0_0/0.18)]"
    >
      <div className="flex items-center gap-2 font-mono text-[11px] tracking-[0.14em] text-neutral-500 uppercase">
        <span className="ping-ring relative h-1.5 w-1.5 rounded-full bg-black text-black" />
        {t('Update')}
      </div>
      <h2 id="update-title" className="mt-1.5 font-semibold text-black">
        {t('A new version of OnePing is available')}
      </h2>
      <p className="mt-1 text-sm text-neutral-600">
        {t(
          'Reload to get the latest features and fixes. Unsaved changes on this page will be lost.',
        )}
      </p>
      <div className="mt-4 flex justify-end gap-2">
        <Button
          variant="secondary"
          onClick={() => {
            const until = Date.now() + SNOOZE_MS;
            setSnoozedUntil(until);
            setNow(Date.now());
          }}
        >
          {t('Later')}
        </Button>
        <Button autoFocus onClick={() => window.location.reload()}>
          {t('Reload now')}
        </Button>
      </div>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { Button } from './ui';
import { t } from '../lib/i18n';

/** Chrome/Edge/Android: the browser's install prompt, kept until we show it. */
interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const DISMISSED_KEY = 'oneping.install-dismissed';

function isStandalone() {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/**
 * In the installed app (not in a browser tab) the page does not zoom: no pinch, no double-tap and
 * no zoom on focusing an input (inputs are 16 px there, see `.pwa` in index.css). The map still
 * pinch-zooms itself. iOS ignores user-scalable=no, so its pinch gesture is cancelled too.
 */
export function lockZoomInInstalledApp() {
  if (!isStandalone()) return;
  document.documentElement.classList.add('pwa');
  document
    .querySelector('meta[name="viewport"]')
    ?.setAttribute(
      'content',
      'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover',
    );
  const cancel = (e: Event) => e.preventDefault();
  document.addEventListener('gesturestart', cancel);
  document.addEventListener('gesturechange', cancel);
  document.addEventListener(
    'touchmove',
    (e) => {
      if (e.touches.length > 1) e.preventDefault();
    },
    { passive: false },
  );
}

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent);

/** Registers the service worker (production builds only), so the dashboard can be installed. */
export function registerServiceWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  });
}

/**
 * Phone banner offering to install OnePing as an app: the browser prompt where there is one
 * (Android), else the Share > Add to Home Screen hint (iPhone). Hidden once installed or closed.
 */
export function InstallAppBanner() {
  const [prompt, setPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [dismissed, setDismissed] = useState(
    () => isStandalone() || localStorage.getItem(DISMISSED_KEY) === '1',
  );

  useEffect(() => {
    const onPrompt = (e: Event) => {
      e.preventDefault();
      setPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => setDismissed(true);
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  if (dismissed || (!prompt && !isIos())) return null;

  function close() {
    localStorage.setItem(DISMISSED_KEY, '1');
    setDismissed(true);
  }

  return (
    <div className="mb-5 flex items-center gap-3 rounded-lg border border-black/10 bg-white/80 p-3 md:hidden">
      <img src="/icon-192.png" alt="" className="h-10 w-10 rounded-lg border border-black/10" />
      <div className="min-w-0 flex-1 text-sm">
        <div className="font-medium text-black">{t('Install OnePing')}</div>
        <div className="text-xs text-neutral-500">
          {prompt
            ? t('Open it from your home screen like an app.')
            : t('Tap Share, then "Add to Home Screen".')}
        </div>
      </div>
      {prompt && (
        <Button
          className="px-3 py-1"
          onClick={() => {
            void prompt.prompt();
            void prompt.userChoice.then(() => setPrompt(null));
          }}
        >
          {t('Install')}
        </Button>
      )}
      <button
        type="button"
        aria-label={t('Close')}
        onClick={close}
        className="px-1 text-lg leading-none text-neutral-400 hover:text-black"
      >
        ×
      </button>
    </div>
  );
}

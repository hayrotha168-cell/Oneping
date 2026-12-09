import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { DISPLAY_TIME_ZONE } from '@netwatch/shared';
import { api } from '../lib/api';
import { setLang, t, useLang } from '../lib/i18n';
import { ME_KEY, useMe } from '../lib/auth';
import { AgentDownloadButton } from './AgentDownload';
import { InstallAppBanner } from './InstallApp';
import { Button, cx } from './ui';

const navCls = ({ isActive }: { isActive: boolean }) =>
  cx(
    'relative px-3 py-1.5 font-mono text-xs tracking-[0.14em] whitespace-nowrap uppercase transition-colors',
    "after:absolute after:inset-x-3 after:-bottom-[13px] after:h-px after:origin-left after:bg-black after:transition-transform after:duration-300 after:content-['']",
    isActive
      ? 'text-black after:scale-x-100'
      : 'text-neutral-500 after:scale-x-0 hover:text-neutral-800',
  );

const NAV = [
  { to: '/', label: 'Overview', end: true, icon: 'M3 12l9-8 9 8M5 10v10h5v-6h4v6h5V10' },
  {
    to: '/sites',
    label: 'Sites',
    end: false,
    icon: 'M4 21V7l8-4 8 4v14M9 21v-5h6v5M8 10h2m4 0h2M8 14h2m4 0h2',
  },
  { to: '/events', label: 'Events', end: false, icon: 'M3 12h4l3-8 4 16 3-8h4' },
  { to: '/versions', label: 'Versions', end: false, icon: 'M12 3v12m0 0-4-4m4 4 4-4M4 17v3h16v-3' },
  {
    to: '/company',
    label: 'Company',
    end: false,
    icon: 'M16 19v-1a4 4 0 0 0-8 0v1M12 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6M20 19v-1a3 3 0 0 0-2.5-3M17 5.5a3 3 0 0 1 0 5.5M4 19v-1a3 3 0 0 1 2.5-3M7 5.5a3 3 0 0 0 0 5.5',
  },
] as const;

/** Phone navigation: a tab bar fixed to the bottom of the screen (hidden from md up). */
function BottomNav() {
  return (
    <nav
      aria-label="Main"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-black/10 bg-white/90 pb-[env(safe-area-inset-bottom)] backdrop-blur-xl md:hidden"
    >
      <div className="grid grid-cols-5">
        {NAV.map((n) => (
          <NavLink
            key={n.to}
            to={n.to}
            end={n.end}
            className={({ isActive }) =>
              cx(
                'flex flex-col items-center gap-1 py-2 font-mono text-[10px] tracking-wider uppercase transition-colors',
                isActive ? 'text-black' : 'text-neutral-400',
              )
            }
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="h-5 w-5"
            >
              <path d={n.icon} />
            </svg>
            {t(n.label)}
          </NavLink>
        ))}
      </div>
    </nav>
  );
}

/** English ⇄ Khmer; shows the language you would switch to. */
export function LanguageSwitch() {
  const lang = useLang();
  return (
    <button
      type="button"
      onClick={() => setLang(lang === 'km' ? 'en' : 'km')}
      title={lang === 'km' ? t('Switch to English') : 'ប្ដូរទៅភាសាខ្មែរ'}
      className="rounded-md border border-black/15 px-2 py-1 text-xs text-neutral-700 transition-colors hover:border-black hover:text-black"
    >
      {lang === 'km' ? 'EN' : 'ខ្មែរ'}
    </button>
  );
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cx('flex items-center gap-2.5 select-none', className)}>
      <img src="/logo-mark.png" alt="" width={28} height={28} className="h-7 w-7" />
      <span className="font-mono text-sm font-semibold tracking-[0.3em] text-black">
        ONEPING<span className="animate-blink">_</span>
      </span>
    </span>
  );
}

const clockFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: DISPLAY_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

function Clock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);
  return (
    <span
      className="hidden font-mono text-xs whitespace-nowrap text-neutral-500 tabular-nums md:inline"
      title={t('Phnom Penh time')}
    >
      ICT {clockFmt.format(now)}
    </span>
  );
}

export function Layout() {
  const me = useMe();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();

  async function logout() {
    await api.logout().catch(() => undefined);
    qc.clear();
    qc.setQueryData(ME_KEY, null);
    navigate('/login', { replace: true });
  }

  return (
    <div className="min-h-screen text-neutral-800">
      <div className="bg-grid" />
      <header className="sticky top-0 z-40 border-b border-black/10 bg-white/70 backdrop-blur-xl">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-4 px-4 md:gap-8">
          <NavLink to="/" aria-label="OnePing home">
            <Logo />
          </NavLink>
          <nav className="hidden gap-1 md:flex">
            {NAV.map((n) => (
              <NavLink key={n.to} to={n.to} end={n.end} className={navCls}>
                {t(n.label)}
              </NavLink>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-2 md:gap-4">
            <Clock />
            <AgentDownloadButton compact />
            {me.data && (
              <NavLink
                to="/company"
                className="hidden items-center gap-2 text-right leading-tight lg:flex"
                title={t('Signed in as {name}', { name: me.data.name })}
              >
                <span>
                  <span className="block text-xs text-neutral-800">{me.data.name}</span>
                  <span className="block font-mono text-[10px] tracking-wider text-neutral-500 uppercase">
                    {me.data.company.name} · {t(me.data.role)}
                  </span>
                </span>
              </NavLink>
            )}
            <LanguageSwitch />
            <Button variant="ghost" onClick={logout} className="px-2 md:px-3.5">
              {t('Log out')}
            </Button>
          </div>
        </div>
        {/* scanning highlight along the header edge */}
        <div className="pointer-events-none absolute inset-x-0 -bottom-px h-px overflow-hidden">
          <div className="animate-scan h-px w-1/3 bg-gradient-to-r from-transparent via-black/70 to-transparent" />
        </div>
      </header>
      {/* key re-runs the entrance animation on every page change */}
      <main
        key={location.pathname}
        className="animate-rise mx-auto max-w-6xl px-4 pt-6 pb-[calc(5rem+env(safe-area-inset-bottom))] md:py-8"
      >
        <InstallAppBanner />
        <Outlet />
      </main>
      <BottomNav />
    </div>
  );
}

export function PageHeader({
  title,
  eyebrow,
  children,
}: {
  title: React.ReactNode;
  eyebrow?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        {eyebrow && (
          <div className="mb-1 font-mono text-[11px] tracking-[0.2em] text-neutral-500 uppercase">
            {eyebrow}
          </div>
        )}
        <h1 className="text-2xl font-semibold tracking-tight text-black">{title}</h1>
      </div>
      <div className="flex items-center gap-2">{children}</div>
    </div>
  );
}

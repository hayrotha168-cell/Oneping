import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { DISPLAY_TIME_ZONE } from '@netwatch/shared';
import { api } from '../lib/api';
import { ME_KEY, useMe } from '../lib/auth';
import { AgentDownloadButton } from './AgentDownload';
import { Button, cx } from './ui';

const navCls = ({ isActive }: { isActive: boolean }) =>
  cx(
    'relative px-3 py-1.5 font-mono text-xs tracking-[0.14em] uppercase transition-colors',
    "after:absolute after:inset-x-3 after:-bottom-[13px] after:h-px after:origin-left after:bg-black after:transition-transform after:duration-300 after:content-['']",
    isActive
      ? 'text-black after:scale-x-100'
      : 'text-neutral-500 after:scale-x-0 hover:text-neutral-800',
  );

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cx('flex items-center gap-2.5 select-none', className)}>
      <span className="relative grid h-6 w-6 place-items-center rounded-md border border-black/80">
        <span className="ping-ring h-1.5 w-1.5 rounded-full bg-black text-black" />
      </span>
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
      className="hidden font-mono text-xs text-neutral-500 tabular-nums md:inline"
      title="Phnom Penh time"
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
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-8 px-4">
          <NavLink to="/" aria-label="OnePing home">
            <Logo />
          </NavLink>
          <nav className="flex gap-1">
            <NavLink to="/" end className={navCls}>
              Overview
            </NavLink>
            <NavLink to="/sites" className={navCls}>
              Sites
            </NavLink>
            <NavLink to="/events" className={navCls}>
              Events
            </NavLink>
            <NavLink to="/versions" className={navCls}>
              Versions
            </NavLink>
            <NavLink to="/company" className={navCls}>
              Company
            </NavLink>
          </nav>
          <div className="ml-auto flex items-center gap-4">
            <Clock />
            <AgentDownloadButton compact />
            {me.data && (
              <NavLink
                to="/company"
                className="hidden items-center gap-2 text-right leading-tight lg:flex"
                title={`Signed in as ${me.data.name}`}
              >
                <span>
                  <span className="block text-xs text-neutral-800">{me.data.name}</span>
                  <span className="block font-mono text-[10px] tracking-wider text-neutral-500 uppercase">
                    {me.data.company.name} · {me.data.role}
                  </span>
                </span>
              </NavLink>
            )}
            <Button variant="ghost" onClick={logout}>
              Log out
            </Button>
          </div>
        </div>
        {/* scanning highlight along the header edge */}
        <div className="pointer-events-none absolute inset-x-0 -bottom-px h-px overflow-hidden">
          <div className="animate-scan h-px w-1/3 bg-gradient-to-r from-transparent via-black/70 to-transparent" />
        </div>
      </header>
      {/* key re-runs the entrance animation on every page change */}
      <main key={location.pathname} className="animate-rise mx-auto max-w-6xl px-4 py-8">
        <Outlet />
      </main>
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

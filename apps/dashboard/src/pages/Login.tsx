import type { ReactNode } from 'react';
import { Navigate, useLocation, useSearchParams } from 'react-router';
import type { Location } from 'react-router';
import { useMe } from '../lib/auth';
import { SignInOptions } from '../components/SignIn';
import { Alert, Card, Label } from '../components/ui';
import { rememberPairing } from '../lib/pairing';
import { t } from '../lib/i18n';
import { LanguageSwitch } from '../components/Layout';

/** Centered card on the dot grid, shared by the login and join pages. */
export function AuthShell({ command, children }: { command: string; children: ReactNode }) {
  return (
    <div className="relative grid min-h-screen place-items-center overflow-hidden px-4">
      <div className="bg-grid" />
      <div className="pointer-events-none absolute top-1/2 left-1/2 h-[520px] w-[520px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-black/[0.04] blur-3xl" />
      <div className="absolute top-4 right-4">
        <LanguageSwitch />
      </div>
      <div className="animate-rise w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center gap-3">
          <img src="/logo.png" alt="OnePing" width={480} height={588} className="h-36 w-auto" />
          <Label className="text-neutral-400">{t('Multi-site device monitoring')}</Label>
        </div>
        <Card glow className="p-6 shadow-[0_0_80px_rgb(0_0_0/0.08)]">
          <div className="mb-5 font-mono text-xs text-neutral-500">
            <span className="text-black">$</span> {command}
          </div>
          {children}
        </Card>
      </div>
    </div>
  );
}

export function LoginPage() {
  const me = useMe();
  const location = useLocation();
  const [params] = useSearchParams();
  const from = (location.state as { from?: Location } | null)?.from?.pathname ?? '/';
  const error = params.get('error');
  // Google and Telegram sign-in leave this page, so a scanned board is remembered for afterwards.
  rememberPairing(from);

  if (me.data) return <Navigate to={from} replace />;

  return (
    <AuthShell command="auth --sign-in">
      <h1 className="text-lg font-semibold text-black">{t('Sign in or create an account')}</h1>
      <p className="mt-1 mb-5 text-sm text-neutral-500">
        {t('New here? Signing in creates your company. Add your sites and devices after.')}
      </p>
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      <SignInOptions />
      <p className="mt-6 text-center font-mono text-[11px] tracking-widest text-neutral-300 uppercase">
        {t('Joining a team? Open the invite link you received')}
      </p>
    </AuthShell>
  );
}

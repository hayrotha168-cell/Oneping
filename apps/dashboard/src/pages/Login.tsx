import type { ReactNode } from 'react';
import { Navigate, useLocation, useSearchParams } from 'react-router';
import type { Location } from 'react-router';
import { useMe } from '../lib/auth';
import { Logo } from '../components/Layout';
import { SignInOptions } from '../components/SignIn';
import { Alert, Card, Label } from '../components/ui';

/** Centered card on the dot grid, shared by the login and join pages. */
export function AuthShell({ command, children }: { command: string; children: ReactNode }) {
  return (
    <div className="relative grid min-h-screen place-items-center overflow-hidden px-4">
      <div className="bg-grid" />
      <div className="pointer-events-none absolute top-1/2 left-1/2 h-[520px] w-[520px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/[0.04] blur-3xl" />
      <div className="animate-rise w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center gap-3">
          <Logo className="scale-125" />
          <Label className="text-neutral-600">Multi-site device monitoring</Label>
        </div>
        <Card glow className="p-6 shadow-[0_0_80px_rgb(255_255_255/0.05)]">
          <div className="mb-5 font-mono text-xs text-neutral-500">
            <span className="text-white">$</span> {command}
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

  if (me.data) return <Navigate to={from} replace />;

  return (
    <AuthShell command="auth --sign-in">
      <h1 className="text-lg font-semibold text-white">Sign in or create an account</h1>
      <p className="mt-1 mb-5 text-sm text-neutral-500">
        New here? Signing in creates your company. Add your sites and devices after.
      </p>
      {error && (
        <div className="mb-4">
          <Alert>{error}</Alert>
        </div>
      )}
      <SignInOptions />
      <p className="mt-6 text-center font-mono text-[11px] tracking-widest text-neutral-700 uppercase">
        Joining a team? Open the invite link you received
      </p>
    </AuthShell>
  );
}

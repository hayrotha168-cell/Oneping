import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import type { Location } from 'react-router';
import { api, errorMessage } from '../lib/api';
import { ME_KEY, useMe } from '../lib/auth';
import { Logo } from '../components/Layout';
import { Alert, Button, Card, Field, Input, Label } from '../components/ui';

export function LoginPage() {
  const me = useMe();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: Location } | null)?.from?.pathname ?? '/';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (me.data) return <Navigate to={from} replace />;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const admin = await api.login(email, password);
      qc.setQueryData(ME_KEY, admin);
      navigate(from, { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative grid min-h-screen place-items-center overflow-hidden px-4">
      <div className="bg-grid" />
      {/* slow beam of light behind the card */}
      <div className="pointer-events-none absolute top-1/2 left-1/2 h-[520px] w-[520px] -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/[0.04] blur-3xl" />
      <div className="animate-rise w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center gap-3">
          <Logo className="scale-125" />
          <Label className="text-neutral-600">Multi-site device monitoring</Label>
        </div>
        <Card glow className="p-6 shadow-[0_0_80px_rgb(255_255_255/0.05)]">
          <div className="mb-5 font-mono text-xs text-neutral-500">
            <span className="text-white">$</span> auth --admin
          </div>
          <form className="space-y-4" onSubmit={submit}>
            <Field label="Email">
              {(id) => (
                <Input
                  id={id}
                  type="email"
                  autoComplete="username"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoFocus
                />
              )}
            </Field>
            <Field label="Password">
              {(id) => (
                <Input
                  id={id}
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                />
              )}
            </Field>
            {error && <Alert>{error}</Alert>}
            <Button type="submit" className="w-full py-2" disabled={busy}>
              {busy ? 'Authenticating…' : 'Sign in →'}
            </Button>
          </form>
        </Card>
        <p className="mt-6 text-center font-mono text-[11px] tracking-widest text-neutral-700 uppercase">
          Authorized personnel only
        </p>
      </div>
    </div>
  );
}

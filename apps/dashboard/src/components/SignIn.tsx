import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api, errorMessage, googleSignInUrl, telegramCallbackUrl } from '../lib/api';
import { ME_KEY } from '../lib/auth';
import { Alert, Button, Field, Input, Label, LoadingBar, cx } from './ui';
import { t } from '../lib/i18n';

export function useProviders() {
  return useQuery({ queryKey: ['auth-providers'], queryFn: api.providers, staleTime: Infinity });
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" className="h-4 w-4">
      <path
        fill="#EA4335"
        d="M12 10.2v3.9h5.5c-.2 1.3-1.6 3.8-5.5 3.8-3.3 0-6-2.7-6-6.1s2.7-6.1 6-6.1c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.8 3.2 14.6 2.2 12 2.2 6.6 2.2 2.2 6.6 2.2 12s4.4 9.8 9.8 9.8c5.7 0 9.4-4 9.4-9.6 0-.6-.1-1.1-.2-1.6H12Z"
      />
    </svg>
  );
}

/** White "Continue with Google" button: a full-page redirect to the Worker's OAuth start. */
export function GoogleButton({ label }: { label?: string }) {
  return (
    <a
      href={googleSignInUrl}
      className="flex w-full items-center justify-center gap-2.5 rounded-md bg-black px-3.5 py-2 text-sm font-medium text-white transition-all duration-200 hover:bg-neutral-800 hover:shadow-[0_0_24px_rgb(0_0_0/0.18)] active:scale-[0.98]"
    >
      <GoogleMark />
      {label ?? t('Continue with Google')}
    </a>
  );
}

/**
 * Telegram's official Login Widget (loaded from telegram.org). It only works on the domain set
 * for the bot with BotFather's /setdomain; after confirming, Telegram redirects to our callback.
 */
export function TelegramLogin({ bot }: { bot: string }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const script = document.createElement('script');
    script.src = 'https://telegram.org/js/telegram-widget.js?22';
    script.async = true;
    script.setAttribute('data-telegram-login', bot);
    script.setAttribute('data-size', 'large');
    script.setAttribute('data-radius', '6');
    script.setAttribute('data-userpic', 'false');
    script.setAttribute('data-request-access', 'write');
    script.setAttribute('data-auth-url', telegramCallbackUrl());
    el.appendChild(script);
    return () => {
      el.innerHTML = '';
    };
  }, [bot]);
  return <div ref={ref} className="flex min-h-10 justify-center" />;
}

/** Local development only: the API enables it with DEV_LOGIN=1. */
function DevLogin() {
  const qc = useQueryClient();
  const [name, setName] = useState('Demo Admin');
  const [email, setEmail] = useState('admin@netwatch.local');
  const login = useMutation({
    mutationFn: () => api.devLogin({ name, email }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ME_KEY }),
  });
  return (
    <form
      className="space-y-3 rounded-lg border border-dashed border-black/15 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        login.mutate();
      }}
    >
      <Label className="text-amber-700/80">{t('Dev login · local only')}</Label>
      <div className="grid grid-cols-2 gap-2">
        <Field label={t('Name')}>
          {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field label={t('Email')}>
          {(id) => (
            <Input id={id} type="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          )}
        </Field>
      </div>
      {login.isError && <Alert>{errorMessage(login.error)}</Alert>}
      <Button type="submit" variant="secondary" className="w-full" disabled={login.isPending}>
        {login.isPending ? t('Signing in…') : t('Sign in (dev)')}
      </Button>
    </form>
  );
}

/** Every configured sign-in method, stacked. */
export function SignInOptions({ className }: { className?: string }) {
  const providers = useProviders();
  if (providers.isPending) return <LoadingBar label={t('Loading')} />;
  if (providers.isError) return <Alert>{errorMessage(providers.error)}</Alert>;
  const p = providers.data;
  const none = !p.google && !p.telegram && !p.dev;
  return (
    <div className={cx('space-y-3', className)}>
      {p.google && <GoogleButton />}
      {p.google && p.telegram && (
        <div className="flex items-center gap-3">
          <span className="h-px flex-1 bg-black/10" />
          <Label>{t('or')}</Label>
          <span className="h-px flex-1 bg-black/10" />
        </div>
      )}
      {p.telegram && <TelegramLogin bot={p.telegram} />}
      {p.dev && <DevLogin />}
      {none && (
        <Alert tone="info">
          {t('Sign-in is not set up yet. Configure Google or Telegram on the API (see README).')}
        </Alert>
      )}
    </div>
  );
}

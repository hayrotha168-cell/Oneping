import { useQuery } from '@tanstack/react-query';
import { Link, Navigate, useParams } from 'react-router';
import { api, errorMessage } from '../lib/api';
import { useMe } from '../lib/auth';
import { SignInOptions } from '../components/SignIn';
import { Alert, Label, LoadingBar } from '../components/ui';
import { AuthShell } from './Login';
import { t } from '../lib/i18n';

/**
 * /join/:token — shows the invite, stores it in a short-lived cookie (POST .../use), then offers
 * the sign-in buttons. The next sign-in joins the company instead of creating a new one.
 */
export function JoinPage() {
  const { token = '' } = useParams();
  const me = useMe();
  const invite = useQuery({
    queryKey: ['invite', token],
    queryFn: async () => {
      const info = await api.inviteInfo(token);
      await api.useInvite(token);
      return info;
    },
    retry: false,
    staleTime: Infinity,
  });

  // Just accepted (or already in this company): go straight to the dashboard.
  if (me.data && invite.data && me.data.company.name === invite.data.company_name) {
    return <Navigate to="/" replace />;
  }

  return (
    <AuthShell command="auth --join">
      {invite.isPending && <LoadingBar label={t('Checking invite')} />}
      {invite.isError && (
        <div className="space-y-4">
          <Alert>{errorMessage(invite.error)}</Alert>
          <Link to="/login" className="block text-center text-sm text-neutral-600 hover:text-black">
            {t('Go to sign in →')}
          </Link>
        </div>
      )}
      {invite.data && (
        <>
          <Label>{t('Invitation')}</Label>
          <h1 className="mt-1 text-lg font-semibold text-black">
            {t('Join {company}', { company: invite.data.company_name })}
          </h1>
          <p className="mt-1 mb-5 text-sm text-neutral-500">
            {t('You will join as {role}. Sign in to accept.', { role: t(invite.data.role) })}
          </p>
          {me.data ? (
            <Alert tone="info">
              {t(
                'You are signed in as {name} ({company}). Log out first to accept this invite with another account.',
                { name: me.data.name, company: me.data.company.name },
              )}{' '}
              <Link to="/" className="text-black underline">
                {t('Open the dashboard')}
              </Link>
            </Alert>
          ) : (
            <SignInOptions />
          )}
        </>
      )}
    </AuthShell>
  );
}

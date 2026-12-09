import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { CreatedInvite, Me, Member, Role } from '@netwatch/shared';
import { api, errorMessage } from '../lib/api';
import { ME_KEY, useMe } from '../lib/auth';
import { formatLocalTime, timeAgo } from '../lib/format';
import { PageHeader } from '../components/Layout';
import { DefaultDevicesCard, DeviceTypesCard } from '../components/DeviceSettings';
import { GoogleButton, TelegramLogin, useProviders } from '../components/SignIn';
import {
  Alert,
  Button,
  Card,
  ConfirmModal,
  Input,
  Label,
  LoadingBar,
  Select,
  Td,
  Th,
  cx,
  staggerStyle,
} from '../components/ui';
import { t } from '../lib/i18n';

const PROVIDER_LABEL: Record<string, string> = {
  google: 'Google',
  telegram: 'Telegram',
  dev: 'Dev',
};

export function CompanyPage() {
  const me = useMe();
  if (!me.data) return <LoadingBar />;
  const isOwner = me.data.role === 'owner';
  return (
    <>
      <PageHeader title={me.data.company.name} eyebrow={t('Company')} />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_340px]">
        <div className="space-y-6">
          <Members me={me.data} />
          {isOwner && <Invites />}
        </div>
        <div className="space-y-6">
          {isOwner && <CompanyName name={me.data.company.name} />}
          <SignInMethods me={me.data} />
          <DeviceTypesCard isOwner={isOwner} />
        </div>
      </div>
      <div className="mt-6">
        <DefaultDevicesCard isOwner={isOwner} />
      </div>
    </>
  );
}

function SectionTitle({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="mb-3">
      <h2 className="font-mono text-xs font-semibold tracking-[0.14em] text-black uppercase">
        {title}
      </h2>
      {hint && <p className="mt-1 text-sm text-neutral-500">{hint}</p>}
    </div>
  );
}

function Avatar({ name, url }: { name: string; url: string | null }) {
  return url ? (
    <img
      src={url}
      alt=""
      referrerPolicy="no-referrer"
      className="h-7 w-7 rounded-full border border-black/15 object-cover"
    />
  ) : (
    <span className="grid h-7 w-7 place-items-center rounded-full border border-black/20 font-mono text-xs text-black">
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

function CompanyName({ name }: { name: string }) {
  const qc = useQueryClient();
  const [value, setValue] = useState(name);
  const save = useMutation({
    mutationFn: () => api.renameCompany(value.trim()),
    onSuccess: () => qc.invalidateQueries({ queryKey: ME_KEY }),
  });
  return (
    <Card className="p-5">
      <SectionTitle title={t('Company name')} />
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Input value={value} maxLength={120} onChange={(e) => setValue(e.target.value)} />
        <Button type="submit" disabled={save.isPending || !value.trim() || value.trim() === name}>
          {t('Save')}
        </Button>
      </form>
      {save.isError && (
        <div className="mt-3">
          <Alert>{errorMessage(save.error)}</Alert>
        </div>
      )}
    </Card>
  );
}

function Members({ me }: { me: Me }) {
  const qc = useQueryClient();
  const isOwner = me.role === 'owner';
  const members = useQuery({ queryKey: ['members'], queryFn: api.members });
  const [removing, setRemoving] = useState<Member | null>(null);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['members'] });
    void qc.invalidateQueries({ queryKey: ME_KEY });
  };
  const setRole = useMutation({
    mutationFn: ({ id, role }: { id: string; role: Role }) => api.setRole(id, role),
    onSettled: refresh,
  });
  const remove = useMutation({
    mutationFn: (id: string) => api.removeMember(id),
    onSuccess: () => {
      setRemoving(null);
      refresh();
    },
  });

  return (
    <Card className="overflow-hidden">
      <div className="p-5 pb-2">
        <SectionTitle
          title={t('Members')}
          hint={t('Owners manage the team and company; members manage sites and devices.')}
        />
      </div>
      {members.isError && <Alert>{errorMessage(members.error)}</Alert>}
      {setRole.isError && (
        <div className="px-5 pb-3">
          <Alert>{errorMessage(setRole.error)}</Alert>
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="min-w-full divide-y divide-black/10">
          <thead>
            <tr>
              <Th className="pl-5">{t('Name')}</Th>
              <Th>{t('Sign-in')}</Th>
              <Th>{t('Role')}</Th>
              <Th>{t('Last login')}</Th>
              {isOwner && <Th />}
            </tr>
          </thead>
          <tbody className="divide-y divide-black/5">
            {members.data?.map((m, i) => (
              <tr
                key={m.id}
                style={staggerStyle(i)}
                className="stagger transition-colors hover:bg-black/[0.03]"
              >
                <Td className="pl-5">
                  <div className="flex items-center gap-3">
                    <Avatar name={m.name} url={m.avatar_url} />
                    <div>
                      <div className="font-medium text-black">
                        {m.name}
                        {m.id === me.id && (
                          <span className="ml-2 text-xs text-neutral-500">{t('you')}</span>
                        )}
                      </div>
                      {m.email && <div className="text-xs text-neutral-500">{m.email}</div>}
                    </div>
                  </div>
                </Td>
                <Td>
                  <div className="flex flex-wrap gap-1">
                    {m.identities.map((idn) => (
                      <span
                        key={idn.provider}
                        title={idn.label}
                        className="rounded border border-black/15 px-1.5 py-0.5 font-mono text-[10px] tracking-wider text-neutral-700 uppercase"
                      >
                        {PROVIDER_LABEL[idn.provider] ?? idn.provider}
                      </span>
                    ))}
                  </div>
                </Td>
                <Td>
                  {isOwner ? (
                    <Select
                      value={m.role}
                      className="w-28"
                      disabled={setRole.isPending}
                      onChange={(e) => setRole.mutate({ id: m.id, role: e.target.value as Role })}
                    >
                      <option value="owner">{t('Owner')}</option>
                      <option value="member">{t('Member')}</option>
                    </Select>
                  ) : (
                    <span className="font-mono text-xs tracking-wider uppercase">{t(m.role)}</span>
                  )}
                </Td>
                <Td className="text-xs text-neutral-500">
                  <span title={m.last_login_at ? formatLocalTime(m.last_login_at) : undefined}>
                    {timeAgo(m.last_login_at)}
                  </span>
                </Td>
                {isOwner && (
                  <Td className="text-right">
                    <Button variant="ghost" className="text-red-600" onClick={() => setRemoving(m)}>
                      {t('Remove')}
                    </Button>
                  </Td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {members.isPending && <LoadingBar />}
      <ConfirmModal
        open={removing !== null}
        title={t('Remove member')}
        message={
          <>
            {t('Remove')} <strong>{removing?.name}</strong>{' '}
            {t('from the company? They are signed out and lose access to all sites.')}
          </>
        }
        confirmLabel={t('Remove')}
        busy={remove.isPending}
        error={remove.isError ? errorMessage(remove.error) : null}
        onConfirm={() => removing && remove.mutate(removing.id)}
        onClose={() => setRemoving(null)}
      />
    </Card>
  );
}

function Invites() {
  const qc = useQueryClient();
  const [role, setRole] = useState<Role>('member');
  const [created, setCreated] = useState<CreatedInvite | null>(null);
  const [copied, setCopied] = useState(false);
  const invites = useQuery({ queryKey: ['invites'], queryFn: api.invites });
  const create = useMutation({
    mutationFn: () => api.createInvite(role),
    onSuccess: (inv) => {
      setCreated(inv);
      setCopied(false);
      void qc.invalidateQueries({ queryKey: ['invites'] });
    },
  });
  const revoke = useMutation({
    mutationFn: (id: string) => api.deleteInvite(id),
    onSuccess: (_, id) => {
      if (created?.id === id) setCreated(null);
      void qc.invalidateQueries({ queryKey: ['invites'] });
    },
  });

  return (
    <Card className="p-5">
      <SectionTitle
        title={t('Invite people')}
        hint={t('Send the link to a teammate. It works once and expires after 7 days.')}
      />
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-32">
          <Select value={role} onChange={(e) => setRole(e.target.value as Role)}>
            <option value="member">{t('Member')}</option>
            <option value="owner">{t('Owner')}</option>
          </Select>
        </div>
        <Button onClick={() => create.mutate()} disabled={create.isPending}>
          {create.isPending ? t('Creating…') : t('Create invite link')}
        </Button>
      </div>
      {create.isError && (
        <div className="mt-3">
          <Alert>{errorMessage(create.error)}</Alert>
        </div>
      )}
      {created && (
        <div className="animate-pop mt-4 rounded-lg border border-black/30 bg-black/[0.04] p-3">
          <Label>
            {t('New {role} invite · copy it now, it is shown once', { role: t(created.role) })}
          </Label>
          <div className="mt-2 flex gap-2">
            <code className="flex-1 truncate rounded-md border border-black/10 bg-white px-3 py-2 font-mono text-xs text-black select-all">
              {created.url}
            </code>
            <Button
              variant="secondary"
              onClick={() =>
                void navigator.clipboard.writeText(created.url).then(() => setCopied(true))
              }
            >
              {copied ? t('Copied') : t('Copy')}
            </Button>
          </div>
        </div>
      )}
      {(invites.data?.length ?? 0) > 0 && (
        <ul className="mt-5 divide-y divide-black/5 border-t border-black/10">
          {invites.data?.map((inv) => (
            <li key={inv.id} className="flex items-center gap-3 py-2.5 text-sm">
              <span className="rounded border border-black/15 px-1.5 py-0.5 font-mono text-[10px] tracking-wider text-neutral-700 uppercase">
                {t(inv.role)}
              </span>
              <span className="flex-1 text-neutral-600">
                {t('by {name} · expires {time}', {
                  name: inv.created_by_name ?? t('someone'),
                  time: formatLocalTime(inv.expires_at),
                })}
              </span>
              <Button
                variant="ghost"
                className="text-red-600"
                disabled={revoke.isPending}
                onClick={() => revoke.mutate(inv.id)}
              >
                {t('Revoke')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function SignInMethods({ me }: { me: Me }) {
  const qc = useQueryClient();
  const providers = useProviders();
  const unlink = useMutation({
    mutationFn: (provider: string) => api.unlinkIdentity(provider),
    onSuccess: () => qc.invalidateQueries({ queryKey: ME_KEY }),
  });
  const has = (p: string) => me.identities.some((i) => i.provider === p);
  const canLinkGoogle = providers.data?.google && !has('google');
  const telegramBot = providers.data?.telegram && !has('telegram') ? providers.data.telegram : null;

  return (
    <Card className="p-5">
      <SectionTitle
        title={t('Your sign-in methods')}
        hint={t('Link both to sign in with either. Keep at least one.')}
      />
      <ul className="space-y-2">
        {me.identities.map((i) => (
          <li
            key={i.provider}
            className="flex items-center gap-3 rounded-md border border-black/10 px-3 py-2"
          >
            <span className="w-20 font-mono text-xs tracking-wider text-black uppercase">
              {PROVIDER_LABEL[i.provider] ?? i.provider}
            </span>
            <span className="flex-1 truncate text-sm text-neutral-600">{i.label}</span>
            <Button
              variant="ghost"
              className={cx('px-2 text-xs', me.identities.length < 2 && 'invisible')}
              disabled={unlink.isPending}
              onClick={() => unlink.mutate(i.provider)}
            >
              {t('Unlink')}
            </Button>
          </li>
        ))}
      </ul>
      {unlink.isError && (
        <div className="mt-3">
          <Alert>{errorMessage(unlink.error)}</Alert>
        </div>
      )}
      {(canLinkGoogle || telegramBot) && (
        <div className="mt-4 space-y-3 border-t border-black/10 pt-4">
          <Label>{t('Link another')}</Label>
          {canLinkGoogle && <GoogleButton label={t('Link Google account')} />}
          {telegramBot && <TelegramLogin bot={telegramBot} />}
        </div>
      )}
    </Card>
  );
}

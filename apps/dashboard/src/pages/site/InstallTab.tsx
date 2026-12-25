import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import type { Site } from '@netwatch/shared';
import { api, errorMessage } from '../../lib/api';
import { AgentDownloadCard, FirmwareDownloadCard } from '../../components/AgentDownload';
import { Alert, Button, Card, ConfirmModal, Label, linkButtonCls } from '../../components/ui';
import { useSiteInvalidation } from './DevicesTab';
import { t } from '../../lib/i18n';

const AGENT_API_URL = import.meta.env.VITE_AGENT_API_URL || window.location.origin;

function CopyField({
  label,
  value,
  mono = true,
}: {
  label: string;
  value: string;
  mono?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <div>
      <Label className="mb-1.5 block">{label}</Label>
      <div className="flex items-stretch gap-2">
        <code
          className={`flex-1 rounded-md border border-black/10 bg-white px-3 py-2 text-base text-black select-all ${mono ? 'font-mono tracking-wider' : ''}`}
        >
          {value}
        </code>
        <Button
          variant="secondary"
          onClick={() => {
            void navigator.clipboard.writeText(value).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? t('Copied') : t('Copy')}
        </Button>
      </div>
    </div>
  );
}

export function InstallTab({ site }: { site: Site }) {
  const [confirm, setConfirm] = useState(false);
  const invalidate = useSiteInvalidation(site.id);
  const rotate = useMutation({
    mutationFn: () => api.rotateKey(site.id),
    onSuccess: () => {
      invalidate();
      setConfirm(false);
    },
  });

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_320px]">
      <Card className="space-y-5 p-5">
        <CopyField label={t('Install key')} value={site.install_key} />
        <CopyField label={t('API URL')} value={AGENT_API_URL} />
        <ol className="space-y-3 text-sm text-neutral-700">
          {[
            t('Download the agent and install it on an always-on Windows PC at the site.'),
            t(
              'Open OnePing Agent, enter the API URL and the install key above, then click Register.',
            ),
            t('The site turns online here within a minute and the devices start reporting.'),
          ].map((step, i) => (
            <li key={step} className="flex gap-3">
              <span className="grid h-5 w-5 shrink-0 place-items-center rounded border border-black/20 font-mono text-[11px] text-black">
                {i + 1}
              </span>
              {step}
            </li>
          ))}
        </ol>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-black/10 pt-4">
          <p className="text-sm text-neutral-700">
            <span className="font-medium text-black">{t('ESP32 board with a screen?')}</span>{' '}
            {t('Enter its ID code or scan its QR code. No key needed.')}
          </p>
          <Link to={`/pair?site=${site.id}`} className={linkButtonCls}>
            {t('Connect a board')}
          </Link>
        </div>
        {rotate.isSuccess && <Alert tone="success">{t('New install key generated.')}</Alert>}
      </Card>
      <div className="space-y-6">
        <AgentDownloadCard />
        <FirmwareDownloadCard />
        <Card className="p-5">
          <h3 className="font-medium text-black">{t('Rotate install key')}</h3>
          <p className="mt-1 text-sm text-neutral-500">
            {t(
              'Use this if the key was shared with the wrong person. The old key stops working for new installs. Agents that are already registered keep working.',
            )}
          </p>
          <Button variant="secondary" className="mt-3" onClick={() => setConfirm(true)}>
            {t('Rotate key')}
          </Button>
        </Card>
      </div>
      <ConfirmModal
        open={confirm}
        title={t('Rotate install key')}
        message={t(
          'Generate a new install key? The current key will stop working for new agent installs.',
        )}
        confirmLabel={t('Rotate key')}
        busy={rotate.isPending}
        error={rotate.isError ? errorMessage(rotate.error) : null}
        onConfirm={() => rotate.mutate()}
        onClose={() => setConfirm(false)}
      />
    </div>
  );
}

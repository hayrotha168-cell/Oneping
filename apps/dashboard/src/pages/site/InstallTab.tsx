import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import type { Site } from '@netwatch/shared';
import { api, errorMessage } from '../../lib/api';
import { Alert, Button, Card, ConfirmModal } from '../../components/ui';
import { useSiteInvalidation } from './DevicesTab';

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
      <div className="mb-1 text-sm font-medium text-slate-700">{label}</div>
      <div className="flex items-stretch gap-2">
        <code
          className={`flex-1 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-base text-slate-900 select-all ${mono ? 'font-mono tracking-wide' : ''}`}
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
          {copied ? 'Copied' : 'Copy'}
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
    <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
      <Card className="space-y-5 p-5">
        <CopyField label="Install key" value={site.install_key} />
        <CopyField label="API URL" value={AGENT_API_URL} />
        <ol className="list-decimal space-y-1.5 pl-5 text-sm text-slate-700">
          <li>Install NetWatch Agent on an always-on Windows PC at the site.</li>
          <li>Open the agent, enter the API URL and the install key above, then click Register.</li>
          <li>The site turns online here within a minute and the devices start reporting.</li>
        </ol>
        {rotate.isSuccess && <Alert tone="success">New install key generated.</Alert>}
      </Card>
      <Card className="p-5">
        <h3 className="font-medium text-slate-900">Rotate install key</h3>
        <p className="mt-1 text-sm text-slate-500">
          Use this if the key was shared with the wrong person. The old key stops working for new
          installs. Agents that are already registered keep working.
        </p>
        <Button variant="secondary" className="mt-3" onClick={() => setConfirm(true)}>
          Rotate key
        </Button>
      </Card>
      <ConfirmModal
        open={confirm}
        title="Rotate install key"
        message="Generate a new install key? The current key will stop working for new agent installs."
        confirmLabel="Rotate key"
        busy={rotate.isPending}
        error={rotate.isError ? errorMessage(rotate.error) : null}
        onConfirm={() => rotate.mutate()}
        onClose={() => setConfirm(false)}
      />
    </div>
  );
}

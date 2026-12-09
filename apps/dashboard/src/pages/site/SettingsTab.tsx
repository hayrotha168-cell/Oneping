import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { siteSettingsSchema } from '@netwatch/shared';
import type { Site, SiteLocation } from '@netwatch/shared';
import { useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api';
import { Alert, Button, Card, ConfirmModal, Field, Input } from '../../components/ui';
import { useSiteInvalidation } from './DevicesTab';
import { LocationPicker } from '../../components/SiteMap';
import { LogoPicker } from '../../components/SiteLogo';
import { dailyReportUrl, siteLogoUrl } from '../../lib/api';
import { formatLocalTime } from '../../lib/format';

const RANGE_MESSAGES: Record<string, string> = {
  ping_interval_sec: 'Enter a whole number from 5 to 3600',
  ping_timeout_ms: 'Enter a whole number from 100 to 10000',
  fail_threshold: 'Enter a whole number from 1 to 20',
};

export function SettingsTab({ site }: { site: Site }) {
  const [name, setName] = useState(site.name);
  const [intervalSec, setIntervalSec] = useState(String(site.ping_interval_sec));
  const [timeoutMs, setTimeoutMs] = useState(String(site.ping_timeout_ms));
  const [threshold, setThreshold] = useState(String(site.fail_threshold));
  const [chatId, setChatId] = useState(site.telegram_chat_id ?? '');
  const [reportChatId, setReportChatId] = useState(site.telegram_report_chat_id ?? '');
  const [reportTime, setReportTime] = useState(site.report_time);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const invalidate = useSiteInvalidation(site.id);

  const values = {
    ping_interval_sec: Number(intervalSec),
    ping_timeout_ms: Number(timeoutMs),
    fail_threshold: Number(threshold),
    telegram_chat_id: chatId.trim() === '' ? null : chatId.trim(),
    telegram_report_chat_id: reportChatId.trim() === '' ? null : reportChatId.trim(),
    report_time: reportTime,
  };
  const dirty =
    name.trim() !== site.name ||
    values.ping_interval_sec !== site.ping_interval_sec ||
    values.ping_timeout_ms !== site.ping_timeout_ms ||
    values.fail_threshold !== site.fail_threshold ||
    values.telegram_chat_id !== site.telegram_chat_id ||
    values.telegram_report_chat_id !== site.telegram_report_chat_id ||
    values.report_time !== site.report_time;

  const save = useMutation({
    mutationFn: () => api.updateSite(site.id, { name: name.trim(), ...values }),
    onSuccess: () => {
      invalidate();
      setSaved(true);
    },
  });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setSaved(false);
    const errs: Record<string, string> = {};
    if (!name.trim()) errs.name = 'Name is required';
    const parsed = siteSettingsSchema.safeParse(values);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0]);
        errs[key] ??= RANGE_MESSAGES[key] ?? issue.message;
      }
    }
    setFieldErrors(errs);
    if (Object.keys(errs).length === 0) save.mutate();
  }

  const timeoutTooLong = values.ping_timeout_ms >= values.ping_interval_sec * 1000;

  return (
    <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
      <div className="space-y-6">
        <Card className="p-5">
          <form className="space-y-4" onSubmit={submit} noValidate>
            <Field label="Site name" error={fieldErrors.name}>
              {(id) => (
                <Input
                  id={id}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={120}
                />
              )}
            </Field>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Ping interval (s)" hint="5–3600" error={fieldErrors.ping_interval_sec}>
                {(id) => (
                  <Input
                    id={id}
                    type="number"
                    min={5}
                    max={3600}
                    value={intervalSec}
                    onChange={(e) => setIntervalSec(e.target.value)}
                  />
                )}
              </Field>
              <Field label="Ping timeout (ms)" hint="100–10000" error={fieldErrors.ping_timeout_ms}>
                {(id) => (
                  <Input
                    id={id}
                    type="number"
                    min={100}
                    max={10000}
                    value={timeoutMs}
                    onChange={(e) => setTimeoutMs(e.target.value)}
                  />
                )}
              </Field>
              <Field
                label="Fail threshold"
                hint="Failed pings in a row before DOWN"
                error={fieldErrors.fail_threshold}
              >
                {(id) => (
                  <Input
                    id={id}
                    type="number"
                    min={1}
                    max={20}
                    value={threshold}
                    onChange={(e) => setThreshold(e.target.value)}
                  />
                )}
              </Field>
            </div>
            {timeoutTooLong && !fieldErrors.ping_timeout_ms && (
              <Alert tone="info">The timeout is longer than the interval; pings may overlap.</Alert>
            )}
            <p className="text-xs text-neutral-500">
              A device is reported down after about {Number(intervalSec) * Number(threshold) || '—'}{' '}
              s without replies.
            </p>
            <Field
              label="Telegram alert log group"
              hint="DOWN / UP and site offline alerts. Chat or group ID (e.g. -1001234567890) or @channelname. Empty = no alerts."
              error={fieldErrors.telegram_chat_id}
            >
              {(id) => (
                <Input
                  id={id}
                  value={chatId}
                  onChange={(e) => setChatId(e.target.value)}
                  className="font-mono"
                />
              )}
            </Field>
            <div className="grid gap-4 sm:grid-cols-[1fr_160px]">
              <Field
                label="Telegram report group"
                hint="Gets the daily PDF report. Can be a different group from the alert log. Empty = no report."
                error={fieldErrors.telegram_report_chat_id}
              >
                {(id) => (
                  <Input
                    id={id}
                    value={reportChatId}
                    onChange={(e) => setReportChatId(e.target.value)}
                    className="font-mono"
                  />
                )}
              </Field>
              <Field
                label="Report time"
                hint="Phnom Penh time; covers the 24 h before"
                error={fieldErrors.report_time}
              >
                {(id) => (
                  <Input
                    id={id}
                    type="time"
                    step={60}
                    required
                    value={reportTime}
                    onChange={(e) => setReportTime(e.target.value)}
                    className="font-mono"
                  />
                )}
              </Field>
            </div>
            {save.isError && <Alert>{errorMessage(save.error)}</Alert>}
            {saved && !dirty && (
              <Alert tone="success">Saved. The agent picks up the change within 60 seconds.</Alert>
            )}
            <div className="flex justify-end">
              <Button type="submit" disabled={save.isPending || !dirty}>
                {save.isPending ? 'Saving…' : 'Save settings'}
              </Button>
            </div>
          </form>
        </Card>
        <LogoCard site={site} />
        <LocationCard site={site} />
      </div>

      <div className="space-y-6">
        <TelegramTest site={site} unsaved={values.telegram_chat_id !== site.telegram_chat_id} />
        <DailyReportCard
          site={site}
          unsaved={
            values.telegram_report_chat_id !== site.telegram_report_chat_id ||
            values.report_time !== site.report_time
          }
        />
        <DangerZone site={site} />
      </div>
    </div>
  );
}

function TelegramTest({ site, unsaved }: { site: Site; unsaved: boolean }) {
  const test = useMutation({ mutationFn: () => api.telegramTest(site.id) });
  return (
    <Card className="p-5">
      <h3 className="font-medium text-black">Alert log test</h3>
      <p className="mt-1 text-sm text-neutral-500">
        {site.telegram_chat_id ? (
          <>
            Sends a test message to <span className="font-mono">{site.telegram_chat_id}</span>.
          </>
        ) : (
          'Save a chat ID first.'
        )}
      </p>
      {unsaved && site.telegram_chat_id && (
        <p className="mt-1 text-xs text-amber-700">Uses the saved chat ID, not the unsaved edit.</p>
      )}
      <Button
        variant="secondary"
        className="mt-3"
        disabled={!site.telegram_chat_id || test.isPending}
        onClick={() => test.mutate()}
      >
        {test.isPending ? 'Sending…' : 'Send test message'}
      </Button>
      <div className="mt-3">
        {test.isSuccess && <Alert tone="success">Sent. Check the Telegram chat.</Alert>}
        {test.isError && <Alert>{errorMessage(test.error)}</Alert>}
      </div>
    </Card>
  );
}

function DangerZone({ site }: { site: Site }) {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const del = useMutation({
    mutationFn: () => api.deleteSite(site.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['overview'] });
      qc.removeQueries({ queryKey: ['site', site.id] });
      navigate('/', { replace: true });
    },
  });
  return (
    <Card className="border-red-500/30 p-5">
      <h3 className="font-medium text-red-600">Delete site</h3>
      <p className="mt-1 text-sm text-neutral-500">
        Removes the site, its devices and its agents. The agent at the site stops syncing.
      </p>
      <Button variant="danger" className="mt-3" onClick={() => setOpen(true)}>
        Delete site
      </Button>
      <ConfirmModal
        open={open}
        title="Delete site"
        message={
          <>
            Permanently delete <strong>{site.name}</strong>, its devices and its registered agents?
            This cannot be undone.
          </>
        }
        confirmLabel="Delete site"
        busy={del.isPending}
        error={del.isError ? errorMessage(del.error) : null}
        onConfirm={() => del.mutate()}
        onClose={() => setOpen(false)}
      />
    </Card>
  );
}

function LocationCard({ site }: { site: Site }) {
  const [location, setLocation] = useState<SiteLocation>({
    latitude: site.latitude,
    longitude: site.longitude,
  });
  const [saved, setSaved] = useState(false);
  const invalidate = useSiteInvalidation(site.id);
  const save = useMutation({
    mutationFn: () => api.updateSite(site.id, location),
    onSuccess: () => {
      invalidate();
      setSaved(true);
    },
  });
  const dirty = location.latitude !== site.latitude || location.longitude !== site.longitude;
  return (
    <Card className="p-5">
      <div className="mb-3 font-mono text-xs font-semibold tracking-[0.14em] text-black uppercase">
        Location
      </div>
      <LocationPicker
        value={location}
        onChange={(v) => {
          setLocation(v);
          setSaved(false);
        }}
      />
      {save.isError && (
        <div className="mt-3">
          <Alert>{errorMessage(save.error)}</Alert>
        </div>
      )}
      <div className="mt-3 flex items-center justify-end gap-3">
        {saved && !dirty && <span className="text-xs text-emerald-700">Saved</span>}
        <Button disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? 'Saving…' : 'Save location'}
        </Button>
      </div>
    </Card>
  );
}

function LogoCard({ site }: { site: Site }) {
  const invalidate = useSiteInvalidation(site.id);
  const qc = useQueryClient();
  const done = () => {
    invalidate();
    void qc.invalidateQueries({ queryKey: ['overview'] });
  };
  const upload = useMutation({
    mutationFn: (logo: Blob) => api.uploadLogo(site.id, logo),
    onSuccess: done,
  });
  const remove = useMutation({ mutationFn: () => api.deleteLogo(site.id), onSuccess: done });
  const error = upload.error ?? remove.error;
  return (
    <Card className="p-5">
      <div className="mb-3 font-mono text-xs font-semibold tracking-[0.14em] text-black uppercase">
        Logo
      </div>
      <LogoPicker
        preview={site.logo_updated_at ? siteLogoUrl(site.id, site.logo_updated_at) : null}
        name={site.name}
        busy={upload.isPending || remove.isPending}
        onPick={(logo) => upload.mutate(logo)}
        onRemove={() => remove.mutate()}
      />
      {error && (
        <div className="mt-3">
          <Alert>{errorMessage(error)}</Alert>
        </div>
      )}
    </Card>
  );
}

function DailyReportCard({ site, unsaved }: { site: Site; unsaved: boolean }) {
  const send = useMutation({ mutationFn: () => api.sendDailyReport(site.id) });
  const on = site.telegram_report_chat_id !== null;
  return (
    <Card className="p-5">
      <h3 className="font-medium text-black">Daily report (PDF)</h3>
      <p className="mt-1 text-sm text-neutral-500">
        {on ? (
          <>
            Every day at <span className="font-mono text-black">{site.report_time}</span> to{' '}
            <span className="font-mono">{site.telegram_report_chat_id}</span>: uptime per device,
            outages and the event list for the 24 hours before.
          </>
        ) : (
          'Off. Save a Telegram report group to send it every day.'
        )}
      </p>
      {on && (
        <p className="mt-2 font-mono text-[11px] text-neutral-500 uppercase">
          Last sent: {site.last_report_at ? formatLocalTime(site.last_report_at) : 'not yet'}
        </p>
      )}
      {unsaved && (
        <p className="mt-1 text-xs text-amber-700">Save settings to apply the new group or time.</p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="secondary" disabled={!on || send.isPending} onClick={() => send.mutate()}>
          {send.isPending ? 'Sending…' : 'Send report now'}
        </Button>
        <a
          href={dailyReportUrl(site.id)}
          download
          className="inline-flex items-center rounded-lg px-3 py-2 text-sm font-medium text-black underline decoration-black/30 hover:decoration-black"
        >
          Download PDF
        </a>
      </div>
      <div className="mt-3">
        {send.isSuccess && <Alert tone="success">Sent. Check the report group.</Alert>}
        {send.isError && <Alert>{errorMessage(send.error)}</Alert>}
      </div>
    </Card>
  );
}

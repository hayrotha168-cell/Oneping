import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import {
  RESTART_MIN_AGENT_VERSION,
  SHUTDOWN_MIN_AGENT_VERSION,
  UNSTABLE_MIN_AGENT_VERSION,
  compareVersions,
  isEsp32Agent,
  siteSettingsSchema,
} from '@netwatch/shared';
import type { Site, SiteLocation } from '@netwatch/shared';
import { useQueryClient } from '@tanstack/react-query';
import { api, errorMessage } from '../../lib/api';
import { Alert, Button, Card, ConfirmModal, Field, Input, cx } from '../../components/ui';
import { useSiteInvalidation } from './DevicesTab';
import { LocationPicker } from '../../components/SiteMap';
import { useAgentVersions } from '../../components/AgentVersion';
import { LogoPicker } from '../../components/SiteLogo';
import { dailyReportUrl, siteLogoUrl } from '../../lib/api';
import { formatLocalTime } from '../../lib/format';
import { TelegramGroupsCard } from '../../components/TelegramGroups';
import { t } from '../../lib/i18n';

// Telegram groups are linked from Telegram (TelegramGroupsCard), not typed here; the offline
// alert and auto restart save on their own (OfflineAlertCard, AutoRestartCard, AutoShutdownCard).
const formSchema = siteSettingsSchema.omit({
  telegram_chat_id: true,
  telegram_report_chat_id: true,
  offline_alert: true,
  auto_restart_time: true,
  auto_shutdown_time: true,
});

const RANGE_MESSAGES: Record<string, string> = {
  ping_interval_sec: 'Enter a whole number from 5 to 3600',
  ping_timeout_ms: 'Enter a whole number from 100 to 10000',
  fail_threshold: 'Enter a whole number from 1 to 20',
  unstable_window: 'Enter a whole number from 2 to 20',
  unstable_fails: 'Enter a whole number from 0 to 20',
};

export function SettingsTab({ site }: { site: Site }) {
  const [name, setName] = useState(site.name);
  const [intervalSec, setIntervalSec] = useState(String(site.ping_interval_sec));
  const [timeoutMs, setTimeoutMs] = useState(String(site.ping_timeout_ms));
  const [threshold, setThreshold] = useState(String(site.fail_threshold));
  const [unstableWindow, setUnstableWindow] = useState(String(site.unstable_window));
  const [unstableFails, setUnstableFails] = useState(String(site.unstable_fails));
  const [reportTime, setReportTime] = useState(site.report_time);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const invalidate = useSiteInvalidation(site.id);

  const values = {
    ping_interval_sec: Number(intervalSec),
    ping_timeout_ms: Number(timeoutMs),
    fail_threshold: Number(threshold),
    unstable_window: Number(unstableWindow),
    unstable_fails: Number(unstableFails),
    report_time: reportTime,
  };
  const dirty =
    name.trim() !== site.name ||
    values.ping_interval_sec !== site.ping_interval_sec ||
    values.ping_timeout_ms !== site.ping_timeout_ms ||
    values.fail_threshold !== site.fail_threshold ||
    values.unstable_window !== site.unstable_window ||
    values.unstable_fails !== site.unstable_fails ||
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
    if (!name.trim()) errs.name = t('Name is required');
    const parsed = formSchema.safeParse(values);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0]);
        const range = RANGE_MESSAGES[key];
        errs[key] ??= range ? t(range) : issue.message;
      }
    }
    if (
      !errs.unstable_fails &&
      !errs.unstable_window &&
      values.unstable_fails > values.unstable_window
    )
      errs.unstable_fails = t('Cannot be more than the pings checked');
    setFieldErrors(errs);
    if (Object.keys(errs).length === 0) save.mutate();
  }

  const timeoutTooLong = values.ping_timeout_ms >= values.ping_interval_sec * 1000;

  return (
    <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_320px]">
      <div className="space-y-6">
        <Card className="p-5">
          <form className="space-y-4" onSubmit={submit} noValidate>
            <Field label={t('Site name')} error={fieldErrors.name}>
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
              <Field
                label={t('Ping interval (s)')}
                hint="5–3600"
                error={fieldErrors.ping_interval_sec}
              >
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
              <Field
                label={t('Ping timeout (ms)')}
                hint="100–10000"
                error={fieldErrors.ping_timeout_ms}
              >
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
                label={t('Fail threshold')}
                hint={t('Failed pings in a row before DOWN')}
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
              <Alert tone="info">
                {t('The timeout is longer than the interval; pings may overlap.')}
              </Alert>
            )}
            <p className="text-xs text-neutral-500">
              {t('A device is reported down after about {s} s without replies.', {
                s: Number(intervalSec) * Number(threshold) || '—',
              })}
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={t('Unstable: pings checked')}
                hint="2–20"
                error={fieldErrors.unstable_window}
              >
                {(id) => (
                  <Input
                    id={id}
                    type="number"
                    min={2}
                    max={20}
                    value={unstableWindow}
                    onChange={(e) => setUnstableWindow(e.target.value)}
                  />
                )}
              </Field>
              <Field
                label={t('Unstable: failed pings')}
                hint={t('0 = off')}
                error={fieldErrors.unstable_fails}
              >
                {(id) => (
                  <Input
                    id={id}
                    type="number"
                    min={0}
                    max={20}
                    value={unstableFails}
                    onChange={(e) => setUnstableFails(e.target.value)}
                  />
                )}
              </Field>
            </div>
            <p className="text-xs text-neutral-500">
              {Number(unstableFails) > 0
                ? t(
                    'UNSTABLE when {f} or more of the last {w} pings failed but the device answers again; back UP after {w} good pings in a row. Needs agent {v}+.',
                    {
                      f: Number(unstableFails),
                      w: Number(unstableWindow) || '—',
                      v: UNSTABLE_MIN_AGENT_VERSION,
                    },
                  )
                : t('UNSTABLE is off for this site.')}
            </p>
            <div className="grid gap-4 sm:grid-cols-[160px_1fr] sm:items-end">
              <Field
                label={t('Report time')}
                hint={t('Phnom Penh time; covers the 24 h before')}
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
              <Alert tone="success">
                {t('Saved. The agent picks up the change within 60 seconds.')}
              </Alert>
            )}
            <div className="flex justify-end">
              <Button type="submit" disabled={save.isPending || !dirty}>
                {save.isPending ? t('Saving…') : t('Save settings')}
              </Button>
            </div>
          </form>
        </Card>
        <TelegramGroupsCard site={site} onChange={invalidate} />
        <LogoCard site={site} />
        <LocationCard site={site} />
      </div>

      <div className="space-y-6">
        <OfflineAlertCard site={site} />
        <AutoRestartCard site={site} />
        <AutoShutdownCard site={site} />
        <TelegramTest site={site} />
        <DailyReportCard site={site} unsaved={values.report_time !== site.report_time} />
        <DangerZone site={site} />
      </div>
    </div>
  );
}

function Switch({
  label,
  on,
  busy,
  onChange,
}: {
  label: string;
  on: boolean;
  busy: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={busy}
      onClick={() => onChange(!on)}
      className={cx(
        'relative mt-0.5 h-6 w-11 shrink-0 rounded-full border transition-colors disabled:opacity-60',
        on ? 'border-black bg-black' : 'border-black/20 bg-black/10',
      )}
    >
      <span
        className={cx(
          'absolute top-0.5 left-0.5 h-[18px] w-[18px] rounded-full bg-white shadow transition-transform',
          on && 'translate-x-5',
        )}
      />
    </button>
  );
}

/** Restarts the agent every day at a set time (saved at once). */
function AutoRestartCard({ site }: { site: Site }) {
  const invalidate = useSiteInvalidation(site.id);
  const [time, setTime] = useState(site.auto_restart_time ?? '03:00');
  const save = useMutation({
    mutationFn: (value: string | null) => api.updateSite(site.id, { auto_restart_time: value }),
    onSuccess: () => invalidate(),
  });
  const saved = save.isPending ? save.variables : site.auto_restart_time;
  const on = saved !== null;
  return (
    <Card className="p-5">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="font-medium text-black">{t('Auto restart')}</h3>
          <p className="mt-1 text-sm text-neutral-500">
            {on
              ? t('The agent restarts every day at {time} (Phnom Penh).', { time: saved })
              : t('Off: the agent restarts only when you ask for it.')}
          </p>
        </div>
        <Switch
          label={t('Auto restart')}
          on={on}
          busy={save.isPending || (!on && !time)}
          onChange={(v) => save.mutate(v ? time : null)}
        />
      </div>
      <div className="mt-3 flex items-end gap-2">
        <Input
          type="time"
          step={60}
          aria-label={t('Restart time')}
          value={time}
          onChange={(e) => setTime(e.target.value)}
          className="w-32 font-mono"
        />
        {on && time !== '' && time !== saved && (
          <Button variant="secondary" disabled={save.isPending} onClick={() => save.mutate(time)}>
            {t('Save')}
          </Button>
        )}
      </div>
      <p className="mt-3 text-xs text-neutral-500">
        {t(
          'On a PC only the OnePing app restarts, not Windows; an ESP32 board restarts fully. Needs agent {v}+.',
          { v: RESTART_MIN_AGENT_VERSION },
        )}
      </p>
      {save.isError && <Alert>{errorMessage(save.error)}</Alert>}
    </Card>
  );
}

/** Daily shutdown of the agent's PC. Windows only, so not shown for a site with an ESP32 board. */
function AutoShutdownCard({ site }: { site: Site }) {
  const invalidate = useSiteInvalidation(site.id);
  const versions = useAgentVersions();
  const [time, setTime] = useState(site.auto_shutdown_time ?? '23:00');
  const [confirm, setConfirm] = useState(false);
  const save = useMutation({
    mutationFn: (value: string | null) => api.updateSite(site.id, { auto_shutdown_time: value }),
    onSuccess: () => invalidate(),
    onSettled: () => setConfirm(false),
  });
  const version = versions.data?.sites.find((s) => s.id === site.id)?.agent_version ?? null;
  const saved = save.isPending ? save.variables : site.auto_shutdown_time;
  const on = saved !== null;
  if (isEsp32Agent(version) && !on) return null;
  return (
    <Card className="p-5">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="font-medium text-black">{t('Auto shutdown (Windows PC)')}</h3>
          <p className="mt-1 text-sm text-neutral-500">
            {on
              ? t('The PC shuts down every day at {time} (Phnom Penh), after a 5-minute warning.', {
                  time: saved,
                })
              : t('Off: OnePing never shuts the PC down.')}
          </p>
        </div>
        <Switch
          label={t('Auto shutdown (Windows PC)')}
          on={on}
          busy={save.isPending || (!on && !time)}
          onChange={(v) => (v ? setConfirm(true) : save.mutate(null))}
        />
      </div>
      <div className="mt-3 flex items-end gap-2">
        <Input
          type="time"
          step={60}
          aria-label={t('Shutdown time')}
          value={time}
          onChange={(e) => setTime(e.target.value)}
          className="w-32 font-mono"
        />
        {on && time !== '' && time !== saved && (
          <Button variant="secondary" disabled={save.isPending} onClick={() => save.mutate(time)}>
            {t('Save')}
          </Button>
        )}
      </div>
      {on && version !== null && compareVersions(version, SHUTDOWN_MIN_AGENT_VERSION) < 0 && (
        <p className="mt-3 text-xs font-medium text-amber-700">
          {t('This PC has agent {version}: it will not shut down until it is updated to {v}.', {
            version,
            v: SHUTDOWN_MIN_AGENT_VERSION,
          })}
        </p>
      )}
      <p className="mt-3 text-xs text-neutral-500">
        {t(
          'Someone at the PC can cancel it for that day. No Telegram alert is sent for this shutdown. Monitoring stops until the PC is turned on again. Needs Windows agent {v}+.',
          { v: SHUTDOWN_MIN_AGENT_VERSION },
        )}
      </p>
      {save.isError && <Alert>{errorMessage(save.error)}</Alert>}
      <ConfirmModal
        open={confirm}
        title={t('Auto shutdown (Windows PC)')}
        message={t(
          'Shut down the PC of {site} every day at {time}? Open programs are closed and unsaved work is lost. Someone must turn the PC on again.',
          { site: site.name, time },
        )}
        confirmLabel={t('Turn on')}
        busy={save.isPending}
        error={null}
        onConfirm={() => save.mutate(time)}
        onClose={() => setConfirm(false)}
      />
    </Card>
  );
}

/** Turns the Telegram message for "agent offline" / "agent back online" on or off (saved at once). */
function OfflineAlertCard({ site }: { site: Site }) {
  const invalidate = useSiteInvalidation(site.id);
  const toggle = useMutation({
    mutationFn: (on: boolean) => api.updateSite(site.id, { offline_alert: on }),
    onSuccess: () => invalidate(),
  });
  const on = toggle.isPending ? toggle.variables : site.offline_alert;
  return (
    <Card className="p-5">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h3 className="font-medium text-black">{t('Agent offline alert')}</h3>
          <p className="mt-1 text-sm text-neutral-500">
            {on
              ? t('A Telegram message is sent when the agent goes offline and when it is back.')
              : t(
                  'Off: no Telegram message when the agent goes offline. The site still shows Offline and the event is logged.',
                )}
          </p>
        </div>
        <Switch
          label={t('Agent offline alert')}
          on={on}
          busy={toggle.isPending}
          onChange={(v) => toggle.mutate(v)}
        />
      </div>
      {toggle.isError && (
        <div className="mt-3">
          <Alert>{errorMessage(toggle.error)}</Alert>
        </div>
      )}
    </Card>
  );
}

function TelegramTest({ site }: { site: Site }) {
  const test = useMutation({ mutationFn: () => api.telegramTest(site.id) });
  return (
    <Card className="p-5">
      <h3 className="font-medium text-black">{t('Alert log test')}</h3>
      <p className="mt-1 text-sm text-neutral-500">
        {site.telegram_chat_id ? (
          <>
            {t('Sends a test message to')}{' '}
            <span className="font-mono">{site.telegram_chat_id}</span>.
          </>
        ) : (
          t('Link an alert log group first.')
        )}
      </p>
      <Button
        variant="secondary"
        className="mt-3"
        disabled={!site.telegram_chat_id || test.isPending}
        onClick={() => test.mutate()}
      >
        {test.isPending ? t('Sending…') : t('Send test message')}
      </Button>
      <div className="mt-3">
        {test.isSuccess && <Alert tone="success">{t('Sent. Check the Telegram chat.')}</Alert>}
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
      <h3 className="font-medium text-red-600">{t('Delete site')}</h3>
      <p className="mt-1 text-sm text-neutral-500">
        {t('Removes the site, its devices and its agents. The agent at the site stops syncing.')}
      </p>
      <Button variant="danger" className="mt-3" onClick={() => setOpen(true)}>
        {t('Delete site')}
      </Button>
      <ConfirmModal
        open={open}
        title={t('Delete site')}
        message={
          <>
            {t('Permanently delete')} <strong>{site.name}</strong>{' '}
            {t(', its devices and its registered agents? This cannot be undone.')}
          </>
        }
        confirmLabel={t('Delete site')}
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
        {t('Location')}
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
        {saved && !dirty && <span className="text-xs text-emerald-700">{t('Saved')}</span>}
        <Button disabled={!dirty || save.isPending} onClick={() => save.mutate()}>
          {save.isPending ? t('Saving…') : t('Save location')}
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
        {t('Logo')}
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
      <h3 className="font-medium text-black">{t('Daily report (PDF)')}</h3>
      <p className="mt-1 text-sm text-neutral-500">
        {on ? (
          <>
            {t('Every day at')} <span className="font-mono text-black">{site.report_time}</span>{' '}
            {t('to')} <span className="font-mono">{site.telegram_report_chat_id}</span>:{' '}
            {t('uptime per device, outages and the event list for the 24 hours before.')}
          </>
        ) : (
          t('Off. Link a Telegram report group to send it every day.')
        )}
      </p>
      {on && (
        <p className="mt-2 font-mono text-[11px] text-neutral-500 uppercase">
          {t('Last sent:')}{' '}
          {site.last_report_at ? formatLocalTime(site.last_report_at) : t('not yet')}
        </p>
      )}
      {unsaved && (
        <p className="mt-1 text-xs text-amber-700">{t('Save settings to apply the new time.')}</p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="secondary" disabled={!on || send.isPending} onClick={() => send.mutate()}>
          {send.isPending ? t('Sending…') : t('Send report now')}
        </Button>
        <a
          href={dailyReportUrl(site.id)}
          download
          className="inline-flex items-center rounded-lg px-3 py-2 text-sm font-medium text-black underline decoration-black/30 hover:decoration-black"
        >
          {t('Download PDF')}
        </a>
      </div>
      <div className="mt-3">
        {send.isSuccess && <Alert tone="success">{t('Sent. Check the report group.')}</Alert>}
        {send.isError && <Alert>{errorMessage(send.error)}</Alert>}
      </div>
    </Card>
  );
}

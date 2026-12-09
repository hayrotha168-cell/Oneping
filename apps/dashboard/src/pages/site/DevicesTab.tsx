import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import {
  HOSTNAME_MIN_AGENT_VERSION,
  HOST_MESSAGE,
  compareVersions,
  createDeviceRequestSchema,
  isIpAddress,
} from '@netwatch/shared';
import type { Device, Site } from '@netwatch/shared';
import { api, errorMessage } from '../../lib/api';
import { formatLocalTime, timeAgo } from '../../lib/format';
import {
  Alert,
  Button,
  Card,
  ConfirmModal,
  Field,
  Input,
  Modal,
  Select,
  StatusDot,
  Td,
  Th,
  cx,
  staggerStyle,
} from '../../components/ui';
import { useDeviceTypes } from '../../components/DeviceSettings';
import { DeviceLog } from './DeviceLog';
import { ScanDialog } from './ScanDialog';

export function useSiteInvalidation(siteId: string) {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['devices', siteId] });
    void qc.invalidateQueries({ queryKey: ['site', siteId] });
    void qc.invalidateQueries({ queryKey: ['overview'] });
  };
}

export function DevicesTab({ site }: { site: Site }) {
  const devices = useQuery({
    queryKey: ['devices', site.id],
    queryFn: () => api.devices(site.id),
    refetchInterval: 15_000,
  });
  const [editing, setEditing] = useState<Device | 'new' | null>(null);
  const [deleting, setDeleting] = useState<Device | null>(null);
  const [viewing, setViewing] = useState<Device | null>(null);
  const [scanning, setScanning] = useState(false);
  const invalidate = useSiteInvalidation(site.id);
  const remove = useMutation({
    mutationFn: (d: Device) => api.deleteDevice(site.id, d.id),
    onSuccess: () => {
      invalidate();
      setDeleting(null);
    },
  });

  const list = useMemo(() => devices.data ?? [], [devices.data]);
  // Checked rows; ids of devices that no longer exist drop out on their own.
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const selected = list.filter((d) => checked.has(d.id));
  const allChecked = list.length > 0 && selected.length === list.length;
  const toggle = (id: string) =>
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const [bulkDeleting, setBulkDeleting] = useState(false);
  const removeMany = useMutation({
    mutationFn: (ids: string[]) => api.deleteDevices(site.id, ids),
    onSuccess: () => {
      invalidate();
      setChecked(new Set());
      setBulkDeleting(false);
    },
  });

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        {selected.length > 0 ? (
          <div className="flex items-center gap-2 text-sm">
            <span className="font-medium text-black">{selected.length} selected</span>
            <Button variant="ghost" onClick={() => setChecked(new Set())}>
              Clear
            </Button>
            <Button
              variant="secondary"
              className="border-red-600/40 text-red-600 hover:border-red-600 hover:bg-red-50"
              onClick={() => setBulkDeleting(true)}
            >
              Delete {selected.length} {selected.length === 1 ? 'device' : 'devices'}
            </Button>
          </div>
        ) : (
          <p className="text-sm text-neutral-500">
            {list.length} devices. Changes reach the agent within 60 seconds.
          </p>
        )}
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => setScanning(true)}>
            Scan network
          </Button>
          <Button onClick={() => setEditing('new')}>+ Add device</Button>
        </div>
      </div>
      {devices.isError && <Alert>{errorMessage(devices.error)}</Alert>}
      <div className="space-y-2 md:hidden">
        {list.map((d) => (
          <Card
            key={d.id}
            className={cx(
              'flex items-start gap-3 p-3',
              !d.enabled && 'opacity-50',
              checked.has(d.id) && 'ring-1 ring-black/40',
            )}
          >
            <input
              type="checkbox"
              aria-label={`Select ${d.name}`}
              checked={checked.has(d.id)}
              onChange={() => toggle(d.id)}
              className="mt-1 h-5 w-5 shrink-0 cursor-pointer accent-black"
            />
            <button
              type="button"
              className="min-w-0 flex-1 text-left"
              onClick={() => setViewing(d)}
            >
              <div className="flex items-center gap-2">
                <StatusDot status={d.enabled ? d.status : 'unknown'} />
                <span className="truncate font-medium text-black">{d.name}</span>
              </div>
              <div className="mt-1 font-mono text-xs text-neutral-700">{d.ip}</div>
              <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-neutral-500">
                <span>{d.type}</span>
                <span className="font-mono">
                  {d.latency_ms != null ? `${d.latency_ms} ms` : '—'}
                </span>
                <span>seen {timeAgo(d.last_seen_at)}</span>
              </div>
            </button>
            <div className="flex shrink-0 flex-col items-end">
              <Button variant="ghost" className="px-2 py-1" onClick={() => setEditing(d)}>
                Edit
              </Button>
              <Button
                variant="ghost"
                className="px-2 py-1 text-red-600"
                onClick={() => setDeleting(d)}
              >
                Delete
              </Button>
            </div>
          </Card>
        ))}
        {devices.isSuccess && list.length === 0 && (
          <Card className="px-4 py-8 text-center text-sm text-neutral-500">
            No devices yet. Add the routers, switches, NVRs and cameras to monitor.
          </Card>
        )}
      </div>
      <Card className="hidden overflow-x-auto md:block">
        <table className="min-w-full divide-y divide-black/10">
          <thead className="bg-black/[0.02]">
            <tr>
              <Th className="w-8">
                <input
                  type="checkbox"
                  aria-label="Select all devices"
                  checked={allChecked}
                  ref={(el) => {
                    if (el) el.indeterminate = selected.length > 0 && !allChecked;
                  }}
                  onChange={() =>
                    setChecked(allChecked ? new Set() : new Set(list.map((d) => d.id)))
                  }
                  disabled={list.length === 0}
                  className="h-4 w-4 cursor-pointer accent-black"
                />
              </Th>
              <Th className="w-8" />
              <Th>Name</Th>
              <Th>Address</Th>
              <Th>Type</Th>
              <Th className="text-right">Latency</Th>
              <Th>Last seen</Th>
              <Th className="text-right">Actions</Th>
            </tr>
          </thead>
          <tbody className="divide-y divide-black/5">
            {list.map((d, i) => (
              <tr
                key={d.id}
                style={staggerStyle(i)}
                onClick={() => setViewing(d)}
                title="Show this device's log"
                className={cx(
                  'stagger cursor-pointer transition-colors hover:bg-black/[0.03]',
                  !d.enabled && 'opacity-50',
                  checked.has(d.id) && 'bg-black/[0.04]',
                )}
              >
                <Td>
                  <input
                    type="checkbox"
                    aria-label={`Select ${d.name}`}
                    checked={checked.has(d.id)}
                    onChange={() => toggle(d.id)}
                    onClick={(e) => e.stopPropagation()}
                    className="h-4 w-4 cursor-pointer accent-black"
                  />
                </Td>
                <Td>
                  <StatusDot status={d.enabled ? d.status : 'unknown'} />
                </Td>
                <Td className="font-medium text-black">
                  {d.name}
                  {!d.enabled && (
                    <span className="ml-2 text-xs font-normal text-neutral-500">(disabled)</span>
                  )}
                </Td>
                <Td className="font-mono text-xs text-neutral-800">{d.ip}</Td>
                <Td>{d.type}</Td>
                <Td className="text-right font-mono text-xs tabular-nums">
                  {d.latency_ms != null ? `${d.latency_ms} ms` : '—'}
                </Td>
                <Td>
                  <span title={d.last_seen_at ? formatLocalTime(d.last_seen_at) : undefined}>
                    {timeAgo(d.last_seen_at)}
                  </span>
                </Td>
                <Td className="text-right whitespace-nowrap">
                  <Button
                    variant="ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      setViewing(d);
                    }}
                  >
                    Log
                  </Button>
                  <Button
                    variant="ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      setEditing(d);
                    }}
                  >
                    Edit
                  </Button>
                  <Button
                    variant="ghost"
                    className="text-red-600"
                    onClick={(e) => {
                      e.stopPropagation();
                      setDeleting(d);
                    }}
                  >
                    Delete
                  </Button>
                </Td>
              </tr>
            ))}
            {devices.isSuccess && list.length === 0 && (
              <tr>
                <Td colSpan={8} className="py-8 text-center text-neutral-500">
                  No devices yet. Add the routers, switches, NVRs and cameras to monitor.
                </Td>
              </tr>
            )}
          </tbody>
        </table>
      </Card>

      <ScanDialog site={site} open={scanning} onClose={() => setScanning(false)} />
      {viewing && (
        <DeviceLog
          siteId={site.id}
          device={list.find((x) => x.id === viewing.id) ?? viewing}
          onClose={() => setViewing(null)}
        />
      )}
      {editing && (
        <DeviceModal
          siteId={site.id}
          device={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
      <ConfirmModal
        open={bulkDeleting}
        title={`Delete ${selected.length} ${selected.length === 1 ? 'device' : 'devices'}`}
        message={
          <>
            Delete{' '}
            <strong>
              {selected
                .slice(0, 5)
                .map((d) => d.name)
                .join(', ')}
              {selected.length > 5 && ` and ${selected.length - 5} more`}
            </strong>
            ? The agent stops pinging them. Their past events stay in the log.
          </>
        }
        confirmLabel={`Delete ${selected.length}`}
        busy={removeMany.isPending}
        error={removeMany.isError ? errorMessage(removeMany.error) : null}
        onConfirm={() => removeMany.mutate(selected.map((d) => d.id))}
        onClose={() => {
          setBulkDeleting(false);
          removeMany.reset();
        }}
      />
      <ConfirmModal
        open={deleting !== null}
        title="Delete device"
        message={
          <>
            Delete <strong>{deleting?.name}</strong> ({deleting?.ip})? The agent stops pinging it.
            Its past events stay in the log.
          </>
        }
        confirmLabel="Delete device"
        busy={remove.isPending}
        error={remove.isError ? errorMessage(remove.error) : null}
        onConfirm={() => deleting && remove.mutate(deleting)}
        onClose={() => {
          setDeleting(null);
          remove.reset();
        }}
      />
    </>
  );
}

function DeviceModal({
  siteId,
  device,
  onClose,
}: {
  siteId: string;
  device: Device | null;
  onClose: () => void;
}) {
  const [name, setName] = useState(device?.name ?? '');
  const [ip, setIp] = useState(device?.ip ?? '');
  const types = useDeviceTypes();
  const typeNames = (types.data ?? []).map((t) => t.name);
  const [chosenType, setType] = useState<string | null>(device?.type ?? null);
  // New devices default to the first type once the list has loaded.
  const type = chosenType ?? typeNames[0] ?? 'Other';
  const [enabled, setEnabled] = useState(device?.enabled ?? true);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const invalidate = useSiteInvalidation(siteId);

  const save = useMutation({
    mutationFn: async () => {
      const body = { name: name.trim(), ip: ip.trim(), type, enabled };
      return device ? api.updateDevice(siteId, device.id, body) : api.createDevice(siteId, body);
    },
    onSuccess: () => {
      invalidate();
      onClose();
    },
  });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = createDeviceRequestSchema.safeParse({
      name: name.trim(),
      ip: ip.trim(),
      type,
      enabled,
    });
    if (!parsed.success) {
      const errs: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? '');
        errs[key] ??= key === 'ip' ? HOST_MESSAGE : issue.message;
      }
      setFieldErrors(errs);
      return;
    }
    setFieldErrors({});
    save.mutate();
  }

  return (
    <Modal
      open
      title={device ? 'Edit device' : 'Add device'}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="device-form" disabled={save.isPending}>
            {save.isPending ? 'Saving…' : device ? 'Save' : 'Add device'}
          </Button>
        </>
      }
    >
      <form id="device-form" className="space-y-4" onSubmit={submit} noValidate>
        <Field label="Name" error={fieldErrors.name}>
          {(id) => (
            <Input
              id={id}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Main router"
              autoFocus
              maxLength={120}
            />
          )}
        </Field>
        <Field
          label="IP address or domain"
          hint="e.g. 192.168.1.1, google.com, or gateway (the agent PC's default gateway)"
          error={fieldErrors.ip}
        >
          {(id) => (
            <Input
              id={id}
              value={ip}
              onChange={(e) => setIp(e.target.value)}
              placeholder="192.168.1.1 or google.com"
              className="font-mono"
              autoCapitalize="none"
              spellCheck={false}
            />
          )}
        </Field>
        <OldAgentNote siteId={siteId} address={ip} />
        <Field label="Type">
          {(id) => (
            <Select id={id} value={type} onChange={(e) => setType(e.target.value)}>
              {[...new Set([...typeNames, type])].map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <label className="flex items-center gap-2 text-sm text-neutral-700">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            className="h-4 w-4 rounded border-black/10"
          />
          Monitor this device
        </label>
      </form>
      {save.isError && <Alert>{errorMessage(save.error)}</Alert>}
    </Modal>
  );
}

/** Agents before 0.1.4 cannot resolve domain names and would report the device as down. */
function OldAgentNote({ siteId, address }: { siteId: string; address: string }) {
  const versions = useQuery({ queryKey: ['agent-versions'], queryFn: api.agentVersions });
  const agent = versions.data?.sites.find((s) => s.id === siteId)?.agent_version;
  const isName = address.trim() !== '' && !isIpAddress(address);
  if (!isName || !agent || compareVersions(agent, HOSTNAME_MIN_AGENT_VERSION) >= 0) return null;
  return (
    <Alert tone="info">
      This site's agent is version {agent}. Domain names need agent {HOSTNAME_MIN_AGENT_VERSION} or
      newer; until the PC is updated (Versions page) this device will show as down.
    </Alert>
  );
}

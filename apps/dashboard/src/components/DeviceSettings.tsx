import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import {
  GATEWAY_ADDRESS,
  HOST_MESSAGE,
  MAX_DEFAULT_DEVICES,
  defaultDeviceSchema,
} from '@netwatch/shared';
import type { DefaultDevice, DeviceTypeInfo } from '@netwatch/shared';
import { api, errorMessage } from '../lib/api';
import { Alert, Button, Card, Input, Select, Td, Th } from './ui';
import { t } from '../lib/i18n';

export const DEVICE_TYPES_KEY = ['device-types'];
export const DEFAULT_DEVICES_KEY = ['default-devices'];

/** The company's device types (names), for pickers. */
export function useDeviceTypes() {
  return useQuery({ queryKey: DEVICE_TYPES_KEY, queryFn: api.deviceTypes, staleTime: 60_000 });
}

function CardTitle({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="mb-3">
      <h2 className="font-mono text-xs font-semibold tracking-[0.14em] text-black uppercase">
        {title}
      </h2>
      <p className="mt-1 text-sm text-neutral-500">{hint}</p>
    </div>
  );
}

/** Add, rename and remove device types (owners); members see the list. */
export function DeviceTypesCard({ isOwner }: { isOwner: boolean }) {
  const types = useDeviceTypes();
  const qc = useQueryClient();
  const [adding, setAdding] = useState('');
  const [editing, setEditing] = useState<{ from: string; to: string } | null>(null);
  const refresh = (list?: DeviceTypeInfo[]) => {
    if (list) qc.setQueryData(DEVICE_TYPES_KEY, list);
    void qc.invalidateQueries({ queryKey: DEVICE_TYPES_KEY });
    // Renames change devices and the default list too.
    void qc.invalidateQueries({ queryKey: ['devices'] });
    void qc.invalidateQueries({ queryKey: DEFAULT_DEVICES_KEY });
  };
  const add = useMutation({
    mutationFn: () => api.addDeviceType(adding.trim()),
    onSuccess: (list) => {
      setAdding('');
      refresh(list);
    },
  });
  const rename = useMutation({
    mutationFn: (e: { from: string; to: string }) => api.renameDeviceType(e.from, e.to.trim()),
    onSuccess: (list) => {
      setEditing(null);
      refresh(list);
    },
  });
  const remove = useMutation({
    mutationFn: (name: string) => api.deleteDeviceType(name),
    onSuccess: () => refresh(),
  });
  const error = add.error ?? rename.error ?? remove.error;

  return (
    <Card className="p-5">
      <CardTitle
        title={t('Device types')}
        hint={
          isOwner
            ? t('Used when adding devices. Renaming updates every device of that type.')
            : t('Only owners can change the list.')
        }
      />
      <ul className="divide-y divide-black/5 rounded-lg border border-black/10 bg-white">
        {(types.data ?? []).map((dt) => (
          <li key={dt.name} className="flex items-center gap-2 px-3 py-2 text-sm">
            {editing?.from === dt.name ? (
              <form
                className="flex flex-1 gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (editing.to.trim()) rename.mutate(editing);
                }}
              >
                <Input
                  autoFocus
                  value={editing.to}
                  maxLength={40}
                  aria-label={t('New name for {name}', { name: dt.name })}
                  onChange={(e) => setEditing({ ...editing, to: e.target.value })}
                  onKeyDown={(e) => e.key === 'Escape' && setEditing(null)}
                />
                <Button type="submit" disabled={rename.isPending || !editing.to.trim()}>
                  {t('Save')}
                </Button>
                <Button variant="ghost" onClick={() => setEditing(null)}>
                  {t('Cancel')}
                </Button>
              </form>
            ) : (
              <>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-black">{dt.name}</span>
                  <span
                    className="block font-mono text-[11px] text-neutral-500"
                    title={t('Devices at all sites plus default devices')}
                  >
                    {dt.device_count === 1
                      ? t('1 device')
                      : t('{n} devices', { n: dt.device_count })}
                  </span>
                </span>
                {isOwner && (
                  <>
                    <Button
                      variant="ghost"
                      onClick={() => setEditing({ from: dt.name, to: dt.name })}
                    >
                      {t('Rename')}
                    </Button>
                    <Button
                      variant="ghost"
                      className="text-red-600"
                      disabled={dt.device_count > 0 || remove.isPending}
                      title={
                        dt.device_count > 0
                          ? t('In use: change those devices to another type first')
                          : undefined
                      }
                      onClick={() => remove.mutate(dt.name)}
                    >
                      {t('Remove')}
                    </Button>
                  </>
                )}
              </>
            )}
          </li>
        ))}
      </ul>
      {isOwner && (
        <form
          className="mt-3 flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (adding.trim()) add.mutate();
          }}
        >
          <Input
            value={adding}
            maxLength={40}
            placeholder={t('New type, e.g. UPS or Printer')}
            aria-label={t('New device type')}
            onChange={(e) => setAdding(e.target.value)}
          />
          <Button type="submit" variant="secondary" disabled={add.isPending || !adding.trim()}>
            {t('Add type')}
          </Button>
        </form>
      )}
      {error && (
        <div className="mt-3">
          <Alert>{errorMessage(error)}</Alert>
        </div>
      )}
    </Card>
  );
}

interface Row {
  key: string;
  name: string;
  ip: string;
  type: string;
}

let rowKey = 0;
const toRow = (d: Omit<DefaultDevice, 'id'>): Row => ({ key: String(++rowKey), ...d });

/** The devices every new site starts with. Owners edit the list and save it as a whole. */
export function DefaultDevicesCard({ isOwner }: { isOwner: boolean }) {
  const saved = useQuery({ queryKey: DEFAULT_DEVICES_KEY, queryFn: api.defaultDevices });
  const types = useDeviceTypes();
  const qc = useQueryClient();
  const [rows, setRows] = useState<Row[] | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [done, setDone] = useState(false);

  // Unedited (null) shows the saved list; the first edit copies it.
  const savedRows = useMemo(() => (saved.data ?? []).map(toRow), [saved.data]);

  const save = useMutation({
    mutationFn: (list: Row[]) =>
      api.saveDefaultDevices(list.map(({ name, ip, type }) => ({ name, ip, type }))),
    onSuccess: (list) => {
      qc.setQueryData(DEFAULT_DEVICES_KEY, list);
      setRows(null);
      void qc.invalidateQueries({ queryKey: DEVICE_TYPES_KEY });
      setDone(true);
    },
  });

  const list = rows ?? savedRows;
  const typeNames = (types.data ?? []).map((dt) => dt.name);
  const dirty =
    saved.data !== undefined &&
    JSON.stringify(list.map(({ name, ip, type }) => [name, ip, type])) !==
      JSON.stringify(saved.data.map(({ name, ip, type }) => [name, ip, type]));

  const update = (key: string, patch: Partial<Row>) => {
    setDone(false);
    setRows(list.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  };

  function submit() {
    const errs: Record<string, string> = {};
    const seen = new Set<string>();
    for (const r of list) {
      const parsed = defaultDeviceSchema.safeParse(r);
      if (!parsed.success) {
        const field = String(parsed.error.issues[0]?.path[0] ?? 'name');
        errs[r.key] =
          field === 'ip'
            ? t(HOST_MESSAGE)
            : field === 'name'
              ? t('Enter a name')
              : t('Pick a type');
      } else if (seen.has(parsed.data.ip)) {
        errs[r.key] = t('This address is already in the list');
      } else {
        seen.add(parsed.data.ip);
      }
    }
    setErrors(errs);
    if (Object.keys(errs).length === 0) save.mutate(list);
  }

  return (
    <Card className="p-5">
      <CardTitle
        title={t('Default devices for new sites')}
        hint={t(
          'Every new site starts with these devices; change them per site afterwards. "{gateway}" pings the agent PC\'s own default gateway (agent 0.1.4+).',
          { gateway: GATEWAY_ADDRESS },
        )}
      />
      <div className="overflow-x-auto rounded-lg border border-black/10 bg-white">
        <table className="min-w-full divide-y divide-black/10">
          <thead className="bg-black/[0.02]">
            <tr>
              <Th>{t('Name')}</Th>
              <Th>{t('IP address or domain')}</Th>
              <Th>{t('Type')}</Th>
              {isOwner && <Th />}
            </tr>
          </thead>
          <tbody className="divide-y divide-black/5">
            {list.length === 0 && (
              <tr>
                <Td colSpan={4} className="py-6 text-center text-neutral-500">
                  {t('New sites start empty.')}
                </Td>
              </tr>
            )}
            {list.map((r) => (
              <tr key={r.key} className="align-top">
                <Td>
                  {isOwner ? (
                    <Input
                      value={r.name}
                      maxLength={120}
                      aria-label={t('Device name')}
                      onChange={(e) => update(r.key, { name: e.target.value })}
                    />
                  ) : (
                    <span className="font-medium text-black">{r.name}</span>
                  )}
                  {errors[r.key] && <p className="mt-1 text-xs text-red-600">{errors[r.key]}</p>}
                </Td>
                <Td>
                  {isOwner ? (
                    <Input
                      value={r.ip}
                      className="font-mono"
                      spellCheck={false}
                      autoCapitalize="none"
                      aria-label={t('IP address or domain')}
                      onChange={(e) => update(r.key, { ip: e.target.value })}
                    />
                  ) : (
                    <span className="font-mono text-xs">{r.ip}</span>
                  )}
                </Td>
                <Td>
                  {isOwner ? (
                    <Select
                      value={r.type}
                      aria-label={t('Device type')}
                      onChange={(e) => update(r.key, { type: e.target.value })}
                    >
                      {[...new Set([...typeNames, r.type])].map((name) => (
                        <option key={name} value={name}>
                          {name}
                        </option>
                      ))}
                    </Select>
                  ) : (
                    r.type
                  )}
                </Td>
                {isOwner && (
                  <Td className="text-right">
                    <Button
                      variant="ghost"
                      className="text-red-600"
                      onClick={() => {
                        setDone(false);
                        setRows(list.filter((x) => x.key !== r.key));
                      }}
                    >
                      {t('Remove')}
                    </Button>
                  </Td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {isOwner && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            disabled={list.length >= MAX_DEFAULT_DEVICES}
            onClick={() => {
              setDone(false);
              setRows([...list, toRow({ name: '', ip: '', type: typeNames[0] ?? 'Other' })]);
            }}
          >
            {t('+ Add device')}
          </Button>
          <span className="flex-1" />
          {dirty && (
            <Button
              variant="ghost"
              onClick={() => {
                setErrors({});
                setRows(null);
              }}
            >
              {t('Undo changes')}
            </Button>
          )}
          <Button disabled={!dirty || save.isPending} onClick={submit}>
            {save.isPending ? t('Saving…') : t('Save default devices')}
          </Button>
        </div>
      )}
      <div className="mt-3 space-y-2">
        {save.isError && <Alert>{errorMessage(save.error)}</Alert>}
        {done && !dirty && (
          <Alert tone="success">{t('Saved. New sites start with this list.')}</Alert>
        )}
      </div>
    </Card>
  );
}

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { normalizePairingCode } from '@netwatch/shared';
import { api, errorMessage } from '../lib/api';
import { useMe } from '../lib/auth';
import { t } from '../lib/i18n';
import { takePairing } from '../lib/pairing';
import { QrScanner } from '../components/QrScanner';
import {
  Alert,
  Button,
  Card,
  Field,
  Input,
  Label,
  LoadingBar,
  Select,
  linkButtonCls,
} from '../components/ui';

/** Goes back to the scanned board after a Google or Telegram sign-in (they return to "/"). */
export function ResumePairing() {
  const me = useMe();
  const navigate = useNavigate();
  const signedIn = !!me.data;
  useEffect(() => {
    if (!signedIn) return;
    const path = takePairing();
    if (path) void navigate(path, { replace: true });
  }, [signedIn, navigate]);
  return null;
}

/** /pair — type the ID code on the board's screen, or scan its QR code with this device's camera. */
function EnterCode() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [text, setText] = useState('');
  const [scanning, setScanning] = useState(false);
  const code = normalizePairingCode(text);
  const open = (c: string) => void navigate({ pathname: `/pair/${c}`, search: params.toString() });

  return (
    <div className="mx-auto w-full max-w-md">
      <Card className="space-y-5 p-5">
        <div>
          <h1 className="text-lg font-semibold text-black">{t('Connect a board')}</h1>
          <p className="mt-1 text-sm text-neutral-500">
            {t('The board shows an ID code and a QR code on its screen. Use either one.')}
          </p>
        </div>
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (code.length === 8) open(code);
          }}
        >
          <Field label={t('ID code')}>
            {(id) => (
              <Input
                id={id}
                value={text}
                onChange={(e) => setText(e.target.value.toUpperCase())}
                placeholder="ABCD-2345"
                maxLength={12}
                autoFocus
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                className="py-3 text-center font-mono text-xl tracking-widest"
              />
            )}
          </Field>
          <Button type="submit" className="w-full py-3" disabled={code.length !== 8}>
            {t('Continue')}
          </Button>
        </form>
        <div className="flex items-center gap-3">
          <span className="h-px flex-1 bg-black/10" />
          <Label>{t('or')}</Label>
          <span className="h-px flex-1 bg-black/10" />
        </div>
        {scanning ? (
          <QrScanner onCode={open} />
        ) : (
          <Button variant="secondary" className="w-full py-3" onClick={() => setScanning(true)}>
            {t('Scan QR code')}
          </Button>
        )}
      </Card>
    </div>
  );
}

export function PairPage() {
  const { code } = useParams();
  return code ? <ConnectBoard key={code} code={code} /> : <EnterCode />;
}

/** /pair/:code — the board is known (also opened by the phone's own camera app): pick the site. */
function ConnectBoard({ code }: { code: string }) {
  const [params] = useSearchParams();
  const qc = useQueryClient();
  const board = useQuery({
    queryKey: ['pairing', code],
    queryFn: () => api.pairing(code),
    retry: false,
    staleTime: Infinity,
  });
  const sites = useQuery({ queryKey: ['sites'], queryFn: api.sites });
  const [chosen, setChosen] = useState(params.get('site') ?? '');
  const list = sites.data ?? [];
  const site = list.find((s) => s.id === chosen) ?? (list.length === 1 ? list[0] : undefined);
  const siteId = site?.id ?? '';
  const connect = useMutation({
    mutationFn: () => api.claimPairing(code, siteId),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['sites'] }),
  });

  return (
    <div className="mx-auto w-full max-w-md">
      <Card className="space-y-5 p-5">
        <h1 className="text-lg font-semibold text-black">{t('Connect a board')}</h1>
        {(board.isPending || sites.isPending) && <LoadingBar label={t('Checking the code')} />}
        {board.isError && (
          <>
            <Alert>{errorMessage(board.error)}</Alert>
            <Link to={{ pathname: '/pair', search: params.toString() }} className={linkButtonCls}>
              {t('Enter another code')}
            </Link>
          </>
        )}
        {sites.isError && <Alert>{errorMessage(sites.error)}</Alert>}

        {connect.isSuccess && site ? (
          <>
            <Alert tone="success">
              {t('Connected to {site}. The board starts within half a minute.', {
                site: site.name,
              })}
            </Alert>
            <Link to={`/sites/${site.id}`} className={linkButtonCls}>
              {t('Open the site')}
            </Link>
          </>
        ) : (
          board.data &&
          sites.data && (
            <form
              className="space-y-5"
              onSubmit={(e) => {
                e.preventDefault();
                connect.mutate();
              }}
            >
              <div>
                <Label>ESP32</Label>
                <p className="mt-1 font-mono text-base text-black">{board.data.hostname}</p>
                <p className="font-mono text-sm text-neutral-500">
                  {[board.data.local_ip, `v${board.data.version}`].filter(Boolean).join(' · ')}
                </p>
                <p className="mt-2 text-sm text-neutral-500">
                  {t("Check that this name and IP address are on the board's screen.")}
                </p>
              </div>
              {list.length === 0 ? (
                <Link to="/sites" className={linkButtonCls}>
                  {t('Create a site first')}
                </Link>
              ) : (
                <>
                  <Field label={t('Connect to site')}>
                    {(id) => (
                      <Select id={id} value={siteId} onChange={(e) => setChosen(e.target.value)}>
                        <option value="" disabled>
                          {t('Choose a site')}
                        </option>
                        {list.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </Select>
                    )}
                  </Field>
                  {site?.site_status === 'online' && (
                    <Alert tone="info">
                      {t(
                        'This site already has an agent online. Two agents would both report its devices.',
                      )}
                    </Alert>
                  )}
                  {connect.isError && <Alert>{errorMessage(connect.error)}</Alert>}
                  <Button
                    type="submit"
                    className="w-full py-3"
                    disabled={!siteId || connect.isPending}
                  >
                    {connect.isPending ? t('Connecting…') : t('Connect')}
                  </Button>
                </>
              )}
            </form>
          )
        )}
      </Card>
    </div>
  );
}

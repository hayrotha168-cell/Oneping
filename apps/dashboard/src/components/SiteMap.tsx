import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { MapContainer, Marker, Popup, TileLayer, useMap, useMapEvents } from 'react-leaflet';
import type { OverviewSite, SiteLocation, SiteStatus } from '@netwatch/shared';
import { siteLogoUrl } from '../lib/api';
import { Button, Input } from './ui';
import { t } from '../lib/i18n';

// OpenStreetMap: no API key. Tile and search use follow the OSM usage policies (light use only).
const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors';
/** Phnom Penh: where the map opens before a pin is set. */
const DEFAULT_CENTER: L.LatLngTuple = [11.5564, 104.9282];

const round = (n: number) => Math.round(n * 1e6) / 1e6;

const STATUS_COLOR: Record<SiteStatus, string> = {
  online: '#10b981',
  offline: '#ef4444',
  unknown: '#a3a3a3',
};

/** Round pin drawn in CSS (Leaflet's default marker images do not survive bundling). */
function dotIcon(color: string, size = 18): L.DivIcon {
  return L.divIcon({
    className: '',
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    popupAnchor: [0, -size / 2],
    html: `<span style="display:block;width:${size}px;height:${size}px;border-radius:9999px;background:${color};border:3px solid #fff;box-shadow:0 0 0 1px rgb(0 0 0 / .35),0 2px 6px rgb(0 0 0 / .35)"></span>`,
  });
}
const PICK_ICON = dotIcon('#0a0a0a', 22);

/** The site's logo in a circle whose ring shows the site status. */
function logoIcon(url: string, color: string, size = 38): L.DivIcon {
  return L.divIcon({
    className: '',
    iconSize: [size, size],
    iconAnchor: [size / 2, size / 2],
    popupAnchor: [0, -size / 2],
    html: `<span style="display:block;width:${size}px;height:${size}px;border-radius:9999px;background:#fff url('${encodeURI(url)}') center/78% no-repeat;border:3px solid ${color};box-shadow:0 2px 6px rgb(0 0 0 / .35)"></span>`,
  });
}

// ---------- Picker ----------

/** Click the map or drag the pin to set a site's location. Both null = no pin. */
export function LocationPicker({
  value,
  onChange,
  height = 260,
}: {
  value: SiteLocation;
  onChange: (v: SiteLocation) => void;
  height?: number;
}) {
  const has = value.latitude !== null && value.longitude !== null;
  const pos: L.LatLngTuple | null = has ? [value.latitude!, value.longitude!] : null;
  const set = (lat: number, lng: number) =>
    onChange({ latitude: round(lat), longitude: round(lng) });
  /** Search and "My location" zoom in to the result; clicks and drags keep the view. */
  const [flyTo, setFlyTo] = useState<L.LatLngTuple | null>(null);
  const jump = (lat: number, lng: number) => {
    set(lat, lng);
    setFlyTo([lat, lng]);
  };
  return (
    <div className="space-y-2">
      <AddressSearch onFound={jump} />
      <div style={{ height }} className="isolate overflow-hidden rounded-lg border border-black/15">
        <MapContainer
          center={pos ?? DEFAULT_CENTER}
          zoom={pos ? 15 : 7}
          scrollWheelZoom={false}
          className="h-full w-full"
        >
          <TileLayer url={TILE_URL} attribution={ATTRIBUTION} />
          <ClickToPlace onPick={set} />
          {pos && (
            <Marker
              position={pos}
              icon={PICK_ICON}
              draggable
              eventHandlers={{
                dragend: (e) => {
                  const p = (e.target as L.Marker).getLatLng();
                  set(p.lat, p.lng);
                },
              }}
            />
          )}
          <FlyTo target={flyTo} />
        </MapContainer>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-neutral-500">
        <span className="font-mono">
          {has
            ? `${value.latitude}, ${value.longitude}`
            : t('Click the map to drop a pin (optional)')}
        </span>
        <span className="flex gap-1">
          <MyLocationButton onFound={jump} />
          {has && (
            <Button variant="ghost" onClick={() => onChange({ latitude: null, longitude: null })}>
              {t('Clear pin')}
            </Button>
          )}
        </span>
      </div>
    </div>
  );
}

function ClickToPlace({ onPick }: { onPick: (lat: number, lng: number) => void }) {
  useMapEvents({ click: (e) => onPick(e.latlng.lat, e.latlng.lng) });
  return null;
}

/** Zooms to a found place. */
function FlyTo({ target }: { target: L.LatLngTuple | null }) {
  const map = useMap();
  useEffect(() => {
    if (target) map.flyTo(target, Math.max(map.getZoom(), 16), { duration: 0.8 });
  }, [map, target]);
  return null;
}

interface NominatimHit {
  lat: string;
  lon: string;
  display_name: string;
}

/** Address search with OpenStreetMap Nominatim (one request per click, as its policy asks). */
function AddressSearch({ onFound }: { onFound: (lat: number, lng: number) => void }) {
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const search = async () => {
    if (!q.trim()) return;
    setBusy(true);
    setNote(null);
    try {
      const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=kh&q=${encodeURIComponent(q.trim())}`;
      const res = await fetch(url, { headers: { 'Accept-Language': 'en' } });
      const hits = (await res.json()) as NominatimHit[];
      const hit = hits[0];
      if (hit) {
        onFound(Number(hit.lat), Number(hit.lon));
        setNote(hit.display_name);
      } else {
        setNote(t('Not found'));
      }
    } catch {
      setNote(t('Search is unavailable'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-1">
      <div className="flex gap-2">
        <Input
          value={q}
          placeholder={t('Search an address or place in Cambodia')}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              void search();
            }
          }}
        />
        <Button variant="secondary" onClick={() => void search()} disabled={busy}>
          {busy ? t('Finding…') : t('Find')}
        </Button>
      </div>
      {note && <p className="truncate text-xs text-neutral-500">{note}</p>}
    </div>
  );
}

function MyLocationButton({ onFound }: { onFound: (lat: number, lng: number) => void }) {
  const [busy, setBusy] = useState(false);
  if (!('geolocation' in navigator)) return null;
  return (
    <Button
      variant="ghost"
      disabled={busy}
      onClick={() => {
        setBusy(true);
        navigator.geolocation.getCurrentPosition(
          (p) => {
            onFound(p.coords.latitude, p.coords.longitude);
            setBusy(false);
          },
          () => setBusy(false),
          { enableHighAccuracy: true, timeout: 10_000 },
        );
      }}
    >
      {busy ? t('Locating…') : t('My location')}
    </Button>
  );
}

// ---------- Overview map ----------

/** All sites with a pin; colour = site status. Click a pin for details. */
export function SitesMap({ sites, height = 360 }: { sites: OverviewSite[]; height?: number }) {
  const pinned = useMemo(
    () => sites.filter((s) => s.latitude !== null && s.longitude !== null),
    [sites],
  );
  const navigate = useNavigate();
  return (
    <div
      style={{ height }}
      className="relative isolate overflow-hidden rounded-xl border border-black/10"
    >
      <MapContainer
        center={DEFAULT_CENTER}
        zoom={7}
        scrollWheelZoom={false}
        className="h-full w-full"
      >
        <TileLayer url={TILE_URL} attribution={ATTRIBUTION} />
        {pinned.map((s) => (
          <Marker
            key={s.id}
            position={[s.latitude!, s.longitude!]}
            icon={
              s.logo_updated_at
                ? logoIcon(siteLogoUrl(s.id, s.logo_updated_at), STATUS_COLOR[s.site_status])
                : dotIcon(STATUS_COLOR[s.site_status])
            }
            title={s.name}
          >
            <Popup>
              <div className="space-y-1 font-sans text-xs text-neutral-700">
                <div className="text-sm font-semibold text-black">{s.name}</div>
                <div className="font-mono uppercase">{t(s.site_status)}</div>
                <div>
                  {t('{up} up · {down} down · {total} total', {
                    up: s.devices_up,
                    down: s.devices_down,
                    total: s.devices_total,
                  })}
                </div>
                <button
                  type="button"
                  className="mt-1 font-medium text-black underline"
                  onClick={() => navigate(`/sites/${s.id}`)}
                >
                  {t('Open site →')}
                </button>
              </div>
            </Popup>
          </Marker>
        ))}
        <FitBounds sites={pinned} />
      </MapContainer>
      {pinned.length === 0 && (
        <div className="pointer-events-none absolute inset-x-0 bottom-3 z-[1000] text-center">
          <span className="rounded-md bg-white/90 px-2 py-1 text-xs text-neutral-600 shadow">
            {t("No site has a location yet — set one in a site's Settings.")}
          </span>
        </div>
      )}
      <Legend />
    </div>
  );
}

/** Fits the map to the pins when the set of pinned sites changes. */
function FitBounds({ sites }: { sites: OverviewSite[] }) {
  const map = useMap();
  const key = sites.map((s) => `${s.id}:${s.latitude}:${s.longitude}`).join('|');
  useEffect(() => {
    if (sites.length === 0) return;
    if (sites.length === 1) {
      map.setView([sites[0]!.latitude!, sites[0]!.longitude!], 14);
      return;
    }
    map.fitBounds(
      sites.map((s): L.LatLngTuple => [s.latitude!, s.longitude!]),
      { padding: [40, 40], maxZoom: 15 },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refit only when pins change
  }, [map, key]);
  return null;
}

function Legend() {
  return (
    <div className="absolute top-3 right-3 z-[1000] flex gap-3 rounded-md bg-white/90 px-2.5 py-1.5 font-mono text-[10px] tracking-wider text-neutral-700 uppercase shadow">
      {(['online', 'offline', 'unknown'] as const).map((s) => (
        <span key={s} className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full" style={{ background: STATUS_COLOR[s] }} />
          {t(s)}
        </span>
      ))}
    </div>
  );
}

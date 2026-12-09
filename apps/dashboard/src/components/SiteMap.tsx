import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useNavigate } from 'react-router';
import {
  APIProvider,
  AdvancedMarker,
  InfoWindow,
  Map,
  Pin,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import type { MapMouseEvent } from '@vis.gl/react-google-maps';
import type { OverviewSite, SiteLocation, SiteStatus } from '@netwatch/shared';
import { Button, Input, cx } from './ui';

/** Browser key (restricted to this site's domains in Google Cloud), so it may ship in the bundle. */
const MAPS_KEY = import.meta.env.VITE_GOOGLE_MAPS_API_KEY ?? '';
const MAP_ID = import.meta.env.VITE_GOOGLE_MAPS_MAP_ID || 'DEMO_MAP_ID';
/** Phnom Penh: where the map opens before a pin is set. */
const DEFAULT_CENTER = { lat: 11.5564, lng: 104.9282 };

export const mapsEnabled = MAPS_KEY !== '';

const round = (n: number) => Math.round(n * 1e6) / 1e6;

function MapsProvider({ children, height }: { children: ReactNode; height: number }) {
  if (!mapsEnabled) {
    return (
      <div
        style={{ height }}
        className="grid place-items-center rounded-lg border border-dashed border-black/15 bg-black/[0.02] p-4 text-center text-sm text-neutral-500"
      >
        Google Maps is not set up yet (VITE_GOOGLE_MAPS_API_KEY).
      </div>
    );
  }
  return (
    <APIProvider apiKey={MAPS_KEY} language="en" region="KH">
      {children}
    </APIProvider>
  );
}

const STATUS_PIN: Record<SiteStatus, { background: string; border: string }> = {
  online: { background: '#10b981', border: '#047857' },
  offline: { background: '#ef4444', border: '#b91c1c' },
  unknown: { background: '#a3a3a3', border: '#525252' },
};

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
  const set = (lat: number, lng: number) =>
    onChange({ latitude: round(lat), longitude: round(lng) });
  return (
    <MapsProvider height={height}>
      <div className="space-y-2">
        <AddressSearch onFound={set} />
        <div style={{ height }} className="overflow-hidden rounded-lg border border-black/15">
          <Map
            mapId={MAP_ID}
            defaultCenter={has ? { lat: value.latitude!, lng: value.longitude! } : DEFAULT_CENTER}
            defaultZoom={has ? 15 : 7}
            gestureHandling="cooperative"
            disableDefaultUI
            zoomControl
            clickableIcons={false}
            onClick={(e: MapMouseEvent) => {
              const p = e.detail.latLng;
              if (p) set(p.lat, p.lng);
            }}
          >
            {has && (
              <AdvancedMarker
                position={{ lat: value.latitude!, lng: value.longitude! }}
                draggable
                onDragEnd={(e) => {
                  const p = e.latLng;
                  if (p) set(p.lat(), p.lng());
                }}
              >
                <Pin background="#0a0a0a" borderColor="#0a0a0a" glyphColor="#fff" />
              </AdvancedMarker>
            )}
            <PanTo location={value} />
          </Map>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-neutral-500">
          <span className="font-mono">
            {has
              ? `${value.latitude}, ${value.longitude}`
              : 'Click the map to drop a pin (optional)'}
          </span>
          <span className="flex gap-1">
            <MyLocationButton onFound={set} />
            {has && (
              <Button variant="ghost" onClick={() => onChange({ latitude: null, longitude: null })}>
                Clear pin
              </Button>
            )}
          </span>
        </div>
      </div>
    </MapsProvider>
  );
}

/** Keeps the pin in view when it is set from the search box or "My location". */
function PanTo({ location }: { location: SiteLocation }) {
  const map = useMap();
  const { latitude, longitude } = location;
  useEffect(() => {
    if (!map || latitude === null || longitude === null) return;
    const bounds = map.getBounds();
    const p = { lat: latitude, lng: longitude };
    if (!bounds?.contains(p)) {
      map.panTo(p);
      if ((map.getZoom() ?? 0) < 14) map.setZoom(15);
    }
  }, [map, latitude, longitude]);
  return null;
}

function AddressSearch({ onFound }: { onFound: (lat: number, lng: number) => void }) {
  const geocoding = useMapsLibrary('geocoding');
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const search = async () => {
    if (!geocoding || !q.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const { results } = await new geocoding.Geocoder().geocode({
        address: q,
        region: 'kh',
      });
      const loc = results[0]?.geometry.location;
      if (loc) onFound(loc.lat(), loc.lng());
      else setError('Not found');
    } catch {
      setError('Not found');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex gap-2">
      <Input
        value={q}
        placeholder="Search an address or place"
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            void search();
          }
        }}
      />
      <Button variant="secondary" onClick={() => void search()} disabled={busy || !geocoding}>
        Find
      </Button>
      {error && <span className="self-center text-xs text-red-600">{error}</span>}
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
      {busy ? 'Locating…' : 'My location'}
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
  const [open, setOpen] = useState<string | null>(null);
  const navigate = useNavigate();
  const selected = pinned.find((s) => s.id === open);
  return (
    <MapsProvider height={height}>
      <div
        style={{ height }}
        className="relative overflow-hidden rounded-xl border border-black/10"
      >
        <Map
          mapId={MAP_ID}
          defaultCenter={DEFAULT_CENTER}
          defaultZoom={7}
          gestureHandling="cooperative"
          disableDefaultUI
          zoomControl
          fullscreenControl
          clickableIcons={false}
        >
          {pinned.map((s) => (
            <AdvancedMarker
              key={s.id}
              position={{ lat: s.latitude!, lng: s.longitude! }}
              title={s.name}
              onClick={() => setOpen(s.id)}
            >
              <Pin {...STATUS_PIN[s.site_status]} glyphColor="#fff" />
            </AdvancedMarker>
          ))}
          {selected && (
            <InfoWindow
              position={{ lat: selected.latitude!, lng: selected.longitude! }}
              pixelOffset={[0, -36]}
              onCloseClick={() => setOpen(null)}
              headerContent={<strong className="text-sm text-black">{selected.name}</strong>}
            >
              <div className="space-y-1 text-xs text-neutral-700">
                <div className="font-mono uppercase">{selected.site_status}</div>
                <div>
                  {selected.devices_up} up · {selected.devices_down} down · {selected.devices_total}{' '}
                  total
                </div>
                <button
                  type="button"
                  className="mt-1 font-medium text-black underline"
                  onClick={() => navigate(`/sites/${selected.id}`)}
                >
                  Open site →
                </button>
              </div>
            </InfoWindow>
          )}
          <FitBounds sites={pinned} />
        </Map>
        {pinned.length === 0 && (
          <div className="pointer-events-none absolute inset-x-0 bottom-3 text-center">
            <span className="rounded-md bg-white/90 px-2 py-1 text-xs text-neutral-600 shadow">
              No site has a location yet — set one in a site's Settings.
            </span>
          </div>
        )}
        <Legend />
      </div>
    </MapsProvider>
  );
}

/** Fits the map to the pins once (and when the set of pinned sites changes). */
function FitBounds({ sites }: { sites: OverviewSite[] }) {
  const map = useMap();
  const core = useMapsLibrary('core');
  const key = sites.map((s) => `${s.id}:${s.latitude}:${s.longitude}`).join('|');
  useEffect(() => {
    if (!map || !core || sites.length === 0) return;
    if (sites.length === 1) {
      map.setCenter({ lat: sites[0]!.latitude!, lng: sites[0]!.longitude! });
      map.setZoom(14);
      return;
    }
    const b = new core.LatLngBounds();
    for (const s of sites) b.extend({ lat: s.latitude!, lng: s.longitude! });
    map.fitBounds(b, 48);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refit only when pins change
  }, [map, core, key]);
  return null;
}

function Legend() {
  return (
    <div className="absolute top-3 left-3 flex gap-3 rounded-md bg-white/90 px-2.5 py-1.5 font-mono text-[10px] tracking-wider text-neutral-700 uppercase shadow">
      {(['online', 'offline', 'unknown'] as const).map((s) => (
        <span key={s} className="flex items-center gap-1.5">
          <span
            className={cx('h-2 w-2 rounded-full')}
            style={{ background: STATUS_PIN[s].background }}
          />
          {s}
        </span>
      ))}
    </div>
  );
}

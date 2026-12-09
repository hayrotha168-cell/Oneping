import { useRef, useState } from 'react';
import { LOGO_MAX_BYTES } from '@netwatch/shared';
import { siteLogoUrl } from '../lib/api';
import { Button, cx } from './ui';
import { t } from '../lib/i18n';

/** A site's logo, or its initials when it has none. */
export function SiteLogo({
  siteId,
  version,
  name,
  size = 36,
  className,
}: {
  siteId: string;
  version: number | null;
  name: string;
  size?: number;
  className?: string;
}) {
  const [broken, setBroken] = useState(false);
  const box = cx('shrink-0 overflow-hidden rounded-lg border border-black/10 bg-white', className);
  if (version && !broken) {
    return (
      <img
        src={siteLogoUrl(siteId, version)}
        alt=""
        width={size}
        height={size}
        style={{ width: size, height: size }}
        className={cx(box, 'object-contain p-0.5')}
        onError={() => setBroken(true)}
      />
    );
  }
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('');
  return (
    <span
      style={{ width: size, height: size, fontSize: size * 0.36 }}
      className={cx(box, 'grid place-items-center font-mono font-semibold text-neutral-600')}
      aria-hidden
    >
      {initials || '·'}
    </span>
  );
}

const LOGO_PX = 256;

/**
 * Shrinks an image to fit 256×256 and re-encodes it as WebP (PNG if the browser cannot).
 * Re-encoding also turns SVG or GIF uploads into a plain raster image.
 */
export async function prepareLogo(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/')) throw new Error(t('Choose an image file'));
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, LOGO_PX / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    canvas.getContext('2d')?.drawImage(img, 0, 0, w, h);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/webp', 0.9),
    );
    if (!blob) throw new Error(t('Could not read this image'));
    if (blob.size > LOGO_MAX_BYTES)
      throw new Error(t('This image is too detailed; try a simpler one'));
    return blob;
  } catch (e) {
    throw e instanceof Error && e.message !== '' ? e : new Error(t('Could not read this image'));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** File picker that hands back a resized logo; shows a preview. */
export function LogoPicker({
  preview,
  name,
  onPick,
  onRemove,
  busy = false,
}: {
  /** Object URL or logo URL currently shown; null = initials. */
  preview: string | null;
  name: string;
  onPick: (logo: Blob) => void;
  onRemove?: () => void;
  busy?: boolean;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex items-center gap-4">
      {preview ? (
        <img
          src={preview}
          alt=""
          className="h-16 w-16 shrink-0 rounded-lg border border-black/10 bg-white object-contain p-1"
        />
      ) : (
        <SiteLogo siteId="" version={null} name={name || '?'} size={64} />
      )}
      <div className="space-y-1.5">
        <div className="flex gap-2">
          <Button variant="secondary" disabled={busy} onClick={() => input.current?.click()}>
            {preview ? t('Change logo') : t('Upload logo')}
          </Button>
          {preview && onRemove && (
            <Button variant="ghost" disabled={busy} onClick={onRemove}>
              {t('Remove')}
            </Button>
          )}
        </div>
        <p className="text-xs text-neutral-500">
          {error ?? t('PNG, JPG or WebP. Resized to 256 px. Optional.')}
        </p>
      </div>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          setError(null);
          prepareLogo(file).then(onPick, (err: unknown) =>
            setError(err instanceof Error ? err.message : t('Could not read this image')),
          );
        }}
      />
    </div>
  );
}

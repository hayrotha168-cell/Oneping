import { useEffect, useId } from 'react';
import type {
  ButtonHTMLAttributes,
  CSSProperties,
  InputHTMLAttributes,
  MouseEvent,
  ReactNode,
  SelectHTMLAttributes,
} from 'react';
import type { DeviceStatus, EventType, SiteStatus } from '@netwatch/shared';

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

/** Lets `.glow` cards light up under the pointer. */
export function trackGlow(e: MouseEvent<HTMLElement>) {
  const r = e.currentTarget.getBoundingClientRect();
  e.currentTarget.style.setProperty('--mx', `${e.clientX - r.left}px`);
  e.currentTarget.style.setProperty('--my', `${e.clientY - r.top}px`);
}

/** Inline style for the n-th item of a `.stagger` list. */
export const staggerStyle = (i: number) => ({ '--i': Math.min(i, 12) }) as CSSProperties;

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';
const variants: Record<Variant, string> = {
  primary:
    'bg-white text-black hover:bg-neutral-200 hover:shadow-[0_0_24px_rgb(255_255_255/0.25)] disabled:bg-neutral-700 disabled:text-neutral-400 disabled:shadow-none',
  secondary:
    'border border-white/15 bg-white/[0.03] text-neutral-200 hover:border-white/40 hover:bg-white/[0.08] hover:text-white disabled:text-neutral-600 disabled:hover:border-white/15',
  danger:
    'border border-red-500/40 bg-red-500/10 text-red-300 hover:bg-red-500 hover:text-white disabled:opacity-40',
  ghost: 'text-neutral-400 hover:bg-white/[0.06] hover:text-white disabled:text-neutral-700',
};

export function Button({
  variant = 'primary',
  className,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type="button"
      {...props}
      className={cx(
        'inline-flex items-center justify-center gap-1.5 rounded-md px-3.5 py-1.5 text-sm font-medium transition-all duration-200 active:scale-[0.97] disabled:cursor-not-allowed disabled:active:scale-100',
        variants[variant],
        className,
      )}
    />
  );
}

/** Same look as a secondary button, for download links. */
export const linkButtonCls =
  'inline-flex items-center gap-1.5 rounded-md border border-white/15 bg-white/[0.03] px-3 py-1.5 text-sm font-medium text-neutral-200 transition-all duration-200 hover:border-white/40 hover:bg-white/[0.08] hover:text-white active:scale-[0.97]';

const inputCls =
  'w-full rounded-md border border-white/12 bg-black/60 px-2.5 py-1.5 text-sm text-white placeholder:text-neutral-600 transition-colors focus:border-white/60 focus:outline-none focus:ring-2 focus:ring-white/10 disabled:opacity-40';

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={cx(inputCls, className)} />;
}

export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={cx(inputCls, 'pr-8', className)} />;
}

/** Small monospace caption, e.g. above a value. */
export function Label({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={cx(
        'font-mono text-[11px] font-medium tracking-[0.14em] text-neutral-500 uppercase',
        className,
      )}
    >
      {children}
    </span>
  );
}

export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block">
        <Label>{label}</Label>
      </label>
      {children(id)}
      {error ? (
        <p className="animate-fade text-xs text-red-400">{error}</p>
      ) : hint ? (
        <p className="text-xs text-neutral-500">{hint}</p>
      ) : null}
    </div>
  );
}

export function Card({
  className,
  children,
  glow = false,
}: {
  className?: string;
  children: ReactNode;
  glow?: boolean;
}) {
  return (
    <div
      onMouseMove={glow ? trackGlow : undefined}
      className={cx(
        'rounded-xl border border-white/10 bg-neutral-950/80 backdrop-blur-sm',
        glow && 'glow',
        className,
      )}
    >
      {children}
    </div>
  );
}

export function Alert({
  tone = 'error',
  children,
}: {
  tone?: 'error' | 'success' | 'info';
  children: ReactNode;
}) {
  const tones = {
    error: 'border-red-500/30 bg-red-500/[0.07] text-red-300',
    success: 'border-emerald-400/30 bg-emerald-400/[0.07] text-emerald-300',
    info: 'border-white/15 bg-white/[0.04] text-neutral-300',
  };
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      className={cx('animate-fade rounded-md border px-3 py-2 text-sm', tones[tone])}
    >
      {children}
    </div>
  );
}

/** Thin indeterminate bar for loading states. */
export function LoadingBar({ label = 'Loading' }: { label?: string }) {
  return (
    <div role="status" className="flex items-center gap-3 py-6">
      <div className="relative h-px w-40 overflow-hidden bg-white/10">
        <div className="animate-sweep absolute inset-y-0 w-1/3 bg-white" />
      </div>
      <Label>
        {label}
        <span className="animate-blink">_</span>
      </Label>
    </div>
  );
}

export function FullPageMessage({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-screen place-items-center bg-black text-sm text-neutral-500">
      <div className="bg-grid" />
      {children}
    </div>
  );
}

export function Modal({
  title,
  open,
  onClose,
  children,
  footer,
}: {
  title: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div
      className="animate-fade fixed inset-0 z-50 grid place-items-center bg-black/70 p-4 backdrop-blur-sm"
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="animate-pop w-full max-w-md rounded-xl border border-white/15 bg-neutral-950 shadow-[0_0_80px_rgb(255_255_255/0.06)]"
      >
        <div className="flex items-center gap-2 border-b border-white/10 px-5 py-3">
          <span className="h-1.5 w-1.5 rounded-full bg-white" />
          <h2 className="font-mono text-sm font-semibold tracking-wide text-white uppercase">
            {title}
          </h2>
        </div>
        <div className="space-y-4 px-5 py-4">{children}</div>
        {footer && (
          <div className="flex justify-end gap-2 border-t border-white/10 px-5 py-3">{footer}</div>
        )}
      </div>
    </div>
  );
}

export function ConfirmModal({
  open,
  title,
  message,
  confirmLabel,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  message: ReactNode;
  confirmLabel: string;
  busy?: boolean;
  error?: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal
      open={open}
      title={title}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" onClick={onConfirm} disabled={busy}>
            {busy ? 'Working…' : confirmLabel}
          </Button>
        </>
      }
    >
      <div className="text-sm text-neutral-300">{message}</div>
      {error && <Alert>{error}</Alert>}
    </Modal>
  );
}

const dotColors: Record<DeviceStatus | SiteStatus, string> = {
  up: 'bg-emerald-400 text-emerald-400 shadow-[0_0_8px_currentColor]',
  online: 'bg-emerald-400 text-emerald-400 shadow-[0_0_8px_currentColor]',
  down: 'bg-red-500 text-red-500 shadow-[0_0_8px_currentColor]',
  offline: 'bg-red-500 text-red-500 shadow-[0_0_8px_currentColor]',
  unknown: 'bg-neutral-600 text-neutral-600',
};

export function StatusDot({ status }: { status: DeviceStatus | SiteStatus }) {
  const live = status !== 'unknown';
  return (
    <span
      title={status}
      aria-label={status}
      className={cx(
        'inline-block h-2 w-2 shrink-0 rounded-full',
        live && 'ping-ring',
        dotColors[status],
      )}
    />
  );
}

const siteBadge: Record<SiteStatus, string> = {
  online: 'border-emerald-400/30 text-emerald-300',
  offline: 'border-red-500/40 text-red-300',
  unknown: 'border-white/15 text-neutral-400',
};

export function SiteStatusBadge({ status }: { status: SiteStatus }) {
  const label = status === 'unknown' ? 'awaiting agent' : status;
  return (
    <span
      className={cx(
        'inline-flex items-center gap-2 rounded-full border bg-black/40 px-2.5 py-0.5 font-mono text-[11px] font-medium tracking-wider uppercase',
        siteBadge[status],
      )}
    >
      <StatusDot status={status} />
      {label}
    </span>
  );
}

const eventBadge: Record<EventType, string> = {
  DOWN: 'border-red-500/40 text-red-300',
  SITE_OFFLINE: 'border-red-500/40 bg-red-500/10 text-red-300',
  UP: 'border-emerald-400/30 text-emerald-300',
  SITE_ONLINE: 'border-emerald-400/30 bg-emerald-400/10 text-emerald-300',
};

export function EventBadge({ event }: { event: EventType }) {
  return (
    <span
      className={cx(
        'inline-flex rounded border px-1.5 py-0.5 font-mono text-[11px] font-medium tracking-wider',
        eventBadge[event],
      )}
    >
      {event}
    </span>
  );
}

export function Th({ children, className }: { children?: ReactNode; className?: string }) {
  return (
    <th
      className={cx(
        'px-3 py-2.5 text-left font-mono text-[11px] font-medium tracking-[0.14em] text-neutral-500 uppercase',
        className,
      )}
    >
      {children}
    </th>
  );
}

export function Td({
  children,
  className,
  colSpan,
}: {
  children?: ReactNode;
  className?: string;
  colSpan?: number;
}) {
  return (
    <td colSpan={colSpan} className={cx('px-3 py-2.5 text-sm text-neutral-300', className)}>
      {children}
    </td>
  );
}

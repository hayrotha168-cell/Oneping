import { useEffect, useRef, useState } from 'react';
import { normalizePairingCode } from '@netwatch/shared';
import { t } from '../lib/i18n';
import { Alert } from './ui';

/** Reads a board's QR code with the camera. Only the ID code is used, never the scanned address. */
export function QrScanner({ onCode }: { onCode: (code: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<'starting' | 'on' | 'failed'>('starting');
  const found = useRef(onCode);
  useEffect(() => {
    found.current = onCode;
  });

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | undefined;
    let timer = 0;

    async function start() {
      const el = video.current;
      if (!el) return;
      const [{ default: jsQR }, media] = await Promise.all([
        import('jsqr'),
        navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }),
      ]);
      stream = media;
      if (stopped) return stop();
      el.srcObject = media;
      await el.play();
      setState('on');
      const canvas = document.createElement('canvas');
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      timer = window.setInterval(() => {
        if (!ctx || !el.videoWidth) return;
        // 640 px is enough for the code and keeps slow phones quick.
        const scale = Math.min(1, 640 / Math.max(el.videoWidth, el.videoHeight));
        canvas.width = Math.round(el.videoWidth * scale);
        canvas.height = Math.round(el.videoHeight * scale);
        ctx.drawImage(el, 0, 0, canvas.width, canvas.height);
        const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const text = jsQR(image.data, image.width, image.height)?.data;
        const code = normalizePairingCode(text?.match(/\/pair\/([\w-]+)$/)?.[1] ?? '');
        if (code.length !== 8) return;
        stop();
        found.current(code);
      }, 200);
    }
    function stop() {
      window.clearInterval(timer);
      stream?.getTracks().forEach((track) => track.stop());
    }

    start().catch(() => {
      stop();
      if (!stopped) setState('failed');
    });
    return () => {
      stopped = true;
      stop();
    };
  }, []);

  if (state === 'failed') {
    return (
      <Alert>
        {t('The camera cannot be used here. Allow it in the browser, or type the ID code.')}
      </Alert>
    );
  }
  return (
    <div className="space-y-2">
      <video
        ref={video}
        muted
        playsInline
        className="aspect-square w-full rounded-lg bg-black object-cover"
      />
      <p className="text-center text-sm text-neutral-500">
        {state === 'on'
          ? t('Point the camera at the QR code on the board.')
          : t('Starting the camera')}
      </p>
    </div>
  );
}

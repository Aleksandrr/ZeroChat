/**
 * SafetyNumberScanner — camera QR scanner for safety-number verification
 * (feature 2026-12-23).
 *
 * Decoding strategy:
 *   1. `BarcodeDetector` (native, Chromium) when available — no extra JS.
 *   2. `jsQR` fallback (~47 KB, dynamically imported ONLY when the native
 *      API is missing and the user opens the scanner) — covers Firefox
 *      and Safari.
 *
 * The decoded BINARY payload is handed to the parent, which verifies it
 * via `verifyScannedSafetyNumber` (libsignal verifyScannableFingerprint).
 * Text-mode decodes are rejected — the payload must be the 74-byte
 * scannable fingerprint, not a URL or text.
 */

import { Camera, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { t } from '@/i18n';

interface SafetyNumberScannerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called with the decoded binary QR payload (scannable fingerprint). */
  onScanned: (payload: Uint8Array) => void;
  /** Called when the camera/decoder is unavailable (no permission, etc). */
  onUnavailable: (reason: string) => void;
}

interface BarcodeDetectorLike {
  detect(source: CanvasImageSource): Promise<{ rawValue: string; rawBytes?: Uint8Array }[]>;
}

export function SafetyNumberScanner({
  open,
  onOpenChange,
  onScanned,
  onUnavailable,
}: SafetyNumberScannerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const stoppedRef = useRef(false);
  const [scanning, setScanning] = useState(false);

  const stop = useCallback(() => {
    stoppedRef.current = true;
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setScanning(false);
  }, []);

  const close = useCallback(() => {
    stop();
    onOpenChange(false);
  }, [stop, onOpenChange]);

  /** Feed a decoded string/bytes to the verifier — binary only. */
  const handleDecode = useCallback(
    (rawBytes: Uint8Array | undefined, rawValue: string) => {
      // The scannable fingerprint is binary; a text-mode decode means the
      // QR isn't a ZeroChat safety-number QR. Convert charCodes back to
      // bytes (jsQR text path) only for printable-payload compat — real
      // fingerprints decode via rawBytes when the API provides them.
      let payload: Uint8Array | undefined = rawBytes;
      if (!payload || payload.length === 0) {
        // BarcodeDetector (pre-2024) only gives rawValue (UTF-8 string);
        // for the fingerprint every char is one byte, so a latin1
        // round-trip restores the exact bytes.
        if (rawValue.length === 74 && !/[\u0100-\uffff]/.test(rawValue)) {
          payload = new Uint8Array(rawValue.length);
          for (let i = 0; i < rawValue.length; i++) payload[i] = rawValue.charCodeAt(i);
        } else {
          return; // not our QR — keep scanning
        }
      }
      stoppedRef.current = true;
      stop();
      onScanned(payload);
      onOpenChange(false);
    },
    [onScanned, onOpenChange, stop],
  );

  useEffect(() => {
    if (!open) {
      stop();
      return;
    }

    stoppedRef.current = false;
    let canvas: HTMLCanvasElement | null = null;
    let ctx: CanvasRenderingContext2D | null = null;
    let detector: BarcodeDetectorLike | null = null;
    let jsqrFn: ((data: Uint8ClampedArray, w: number, h: number) => { data: Uint8ClampedArray | null } | null) | null = null;
    let detectorBooted = false; // jsQR fallback requested after native failed

    const scanFrame = () => {
      if (stoppedRef.current) return;
      const video = videoRef.current;
      if (video && video.readyState === video.HAVE_ENOUGH_DATA && ctx && canvas) {
        const w = video.videoWidth;
        const h = video.videoHeight;
        if (w > 0 && h > 0) {
          canvas.width = w;
          canvas.height = h;
          ctx.drawImage(video, 0, 0, w, h);
          if (detector) {
            void detector
              .detect(canvas)
              .then((codes) => {
                for (const code of codes) {
                  handleDecode(
                    code.rawBytes && code.rawBytes.length > 0 ? code.rawBytes : undefined,
                    code.rawValue,
                  );
                }
              })
              .catch(() => { /* transient — next frame retries */ });
          } else if (jsqrFn) {
            const image = ctx.getImageData(0, 0, w, h);
            const res = jsqrFn(image.data, w, h);
            if (res?.data) {
              // jsQR returns decoded BYTES of the QR segment.
              const bytes = res.data;
              handleDecode(new Uint8Array(bytes), '');
            }
          }
        }
      }
      rafRef.current = requestAnimationFrame(scanFrame);
    };

    const boot = async () => {
      try {
        streamRef.current = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
          audio: false,
        });
        if (stoppedRef.current) {
          streamRef.current.getTracks().forEach((track) => track.stop());
          return;
        }
        if (videoRef.current) {
          videoRef.current.srcObject = streamRef.current;
          await videoRef.current.play();
        }
        setScanning(true);

        canvas = document.createElement('canvas');
        ctx = canvas.getContext('2d', { willReadFrequently: true });

        // 1) Native BarcodeDetector with the qr format.
        const BD = (window as unknown as { BarcodeDetector?: new (opts: { formats: string[] }) => BarcodeDetectorLike }).BarcodeDetector;
        if (BD) {
          try {
            detector = new BD({ formats: ['qr_code'] });
          } catch {
            detector = null; // format unsupported
          }
        }

        // 2) jsQR fallback — loaded lazily, only if needed.
        if (!detector && !detectorBooted) {
          detectorBooted = true;
          const { default: jsQR } = await import('jsqr');
          jsqrFn = jsQR as unknown as typeof jsqrFn;
        }

        rafRef.current = requestAnimationFrame(scanFrame);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error('[SafetyNumberScanner] camera/decoder unavailable:', message);
        stop();
        onUnavailable(message);
        onOpenChange(false);
      }
    };

    void boot();

    return () => {
      stop();
    };
  }, [open, handleDecode, onOpenChange, onUnavailable, stop]);

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) close(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('settings.safety.qrScanTitle')}</DialogTitle>
          <DialogDescription>
            {t('settings.safety.qrScanDescription')}
          </DialogDescription>
        </DialogHeader>
        <div className="relative overflow-hidden rounded-lg bg-black aspect-square flex items-center justify-center">
          <video
            ref={videoRef}
            className="absolute inset-0 h-full w-full object-cover"
            muted
            playsInline
            aria-label={t('settings.safety.qrScanTitle')}
          />
          {scanning && (
            <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
              <div className="h-48 w-48 border-2 border-white/80 rounded-lg shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]" />
            </div>
          )}
          {!scanning && (
            <div className="text-white/80 flex flex-col items-center gap-2 z-10">
              <Camera className="h-8 w-8" aria-hidden="true" />
            </div>
          )}
        </div>
        <div className="flex justify-end">
          <Button variant="outline" onClick={close}>
            <X className="h-4 w-4" aria-hidden="true" />
            {t('common.cancel')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

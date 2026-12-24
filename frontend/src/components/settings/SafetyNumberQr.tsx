/**
 * SafetyNumberQr — renders the binary scannable fingerprint of a safety
 * number as a QR code (SVG, no canvas — CSP-safe).
 *
 * Part of the QR safety numbers feature (2026-12-23). The other party
 * scans this QR with their camera; their client feeds the decoded bytes
 * into `verifyScannedSafetyNumber` (libsignal's
 * verifyScannableFingerprint) which validates BOTH identity keys at once.
 *
 * The QR encoder is dynamically imported (bundle budget: the initial JS
 * stays untouched; ~3 KB loads only when verification is used).
 */

import { Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';

import { t } from '@/i18n';
import { buildQrMatrix, type QrMatrix } from '@/lib/qr/qr-render';

interface SafetyNumberQrProps {
  /** Binary scannable fingerprint (WasmSafetyNumber.scannable). */
  scannable: Uint8Array;
  /** Rendered QR size in px (SVG viewBox scales losslessly). */
  size?: number;
}

export function SafetyNumberQr({ scannable, size = 208 }: SafetyNumberQrProps) {
  const [matrix, setMatrix] = useState<QrMatrix | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setMatrix(null);
    setFailed(false);
    buildQrMatrix(scannable)
      .then((m) => {
        if (!cancelled) setMatrix(m);
      })
      .catch((err) => {
        console.error('[SafetyNumberQr] failed to build QR matrix:', err);
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
    // scannable is a fresh Uint8Array per computation; re-render on
    // identity changes is driven by the parent re-mounting with new props.
  }, [scannable]);

  if (failed) return null;

  if (!matrix) {
    return (
      <div
        className="flex items-center justify-center rounded-lg border bg-white"
        style={{ width: size, height: size }}
        aria-label="QR loading"
        role="img"
      >
        <Loader2 className="h-6 w-6 animate-spin text-neutral-400" aria-hidden="true" />
      </div>
    );
  }

  const quiet = 4; // QR spec: 4-module quiet zone
  const total = matrix.count + quiet * 2;

  return (
    <div
      className="rounded-lg border bg-white p-2"
      style={{ width: size + 16, height: size + 16 }}
    >
      <svg
        viewBox={`0 0 ${total} ${total}`}
        width={size}
        height={size}
        shapeRendering="crispEdges"
        role="img"
        aria-label={t('safety.qrImageLabel')}
      >
        {/* White background incl. quiet zone */}
        <rect x="0" y="0" width={total} height={total} fill="#ffffff" />
        {matrix.modules.map((row, r) =>
          row.map((dark, c) =>
            dark ? (
              <rect
                key={`${r}-${c}`}
                x={c + quiet}
                y={r + quiet}
                width={1}
                height={1}
                fill="#000000"
              />
            ) : null,
          ),
        )}
      </svg>
    </div>
  );
}

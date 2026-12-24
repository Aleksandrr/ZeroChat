/**
 * SafetyNumberDialog — detailed safety number view for a single contact.
 *
 * Opened from SafetyNumbersPanel when the user taps a contact row. Shows:
 *   - The full 60-digit safety number (mono, wrap-all)
 *   - Copy-to-clipboard button
 *   - "Подтвердить" button → marks the contact as verified (local TOFU state)
 *   - When status === 'changed' → warning block + "Подтвердить новый ключ"
 *     button (calls acceptChangedIdentity to re-seed the TOFU state)
 *
 * No mandatory verification — the dialog is purely informational.
 */

import {
  AlertTriangle,
  Check,
  Copy,
  QrCode,
  RotateCw,
  ScanLine,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { useEffect, useState } from 'react';

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { t } from '@/i18n';
import {
  acceptChangedIdentity,
  formatSafetyNumberFull,
  markContactVerified,
  type SafetyNumberStatus,
} from '@/lib/signal/safety-number';
import { generateSafetyNumberFull, verifyScannedSafetyNumber } from '@/lib/signal/signal-qr';
import { base64ToUint8Array } from '@/lib/utils/buffer';

import { SafetyNumberQr } from './SafetyNumberQr';
import { SafetyNumberScanner } from './SafetyNumberScanner';

export interface SafetyNumberEntry {
  userId: string;
  username: string;
  displayName?: string | undefined;
  avatar?: string | undefined;
  /** 60-digit displayable safety number, or undefined if not yet computable. */
  safetyNumber?: string | undefined;
  /** Current TOFU status for this contact. */
  status: SafetyNumberStatus;
  /** Base64 identity pubkey from the server (for acceptChangedIdentity). */
  identityPubBase64?: string | undefined;
}

interface SafetyNumberDialogProps {
  entry: SafetyNumberEntry;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called when the user marks the contact as verified / accepts a change. */
  onStatusChange?: (newStatus: SafetyNumberStatus) => void;
}

export function SafetyNumberDialog({
  entry,
  open,
  onOpenChange,
  onStatusChange,
}: SafetyNumberDialogProps) {
  const [copied, setCopied] = useState(false);
  const [currentStatus, setCurrentStatus] = useState<SafetyNumberStatus>(entry.status);
  // ==================== QR safety numbers (feature 2026-12-23) ====================
  const [showQr, setShowQr] = useState(false);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannable, setScannable] = useState<Uint8Array | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);

  // Sync local status when entry changes (e.g. dialog reopened for a different contact).
  useEffect(() => {
    setCurrentStatus(entry.status);
    setShowQr(false);
    setQrError(null);
  }, [entry.userId, entry.status]);

  // QR (feature 2026-12-23): compute the binary scannable fingerprint of
  // MY side of the pair while the dialog is open (cheap wasm call), so the
  // «Показать QR» button can render it instantly.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setScannable(null);
    if (entry.userId && entry.identityPubBase64) {
      const contactKey = base64ToUint8Array(entry.identityPubBase64);
      generateSafetyNumberFull(entry.userId, contactKey)
        .then((full) => {
          if (!cancelled) setScannable(full.scannable);
        })
        .catch((err) => {
          console.error('[SafetyNumberDialog] generateSafetyNumberFull failed:', err);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [open, entry.userId, entry.identityPubBase64]);

  /** The other side's QR was scanned — verify both identity keys at once. */
  const handleScanned = async (payload: Uint8Array) => {
    if (!entry.userId || !entry.identityPubBase64) return;
    try {
      const contactKey = base64ToUint8Array(entry.identityPubBase64);
      const ok = await verifyScannedSafetyNumber(payload, entry.userId, contactKey);
      if (ok) {
        markContactVerified(entry.userId);
        setCurrentStatus('verified');
        onStatusChange?.('verified');
      } else {
        setQrError(t('safety.qrMismatch'));
      }
    } catch (err) {
      console.error('[SafetyNumberDialog] verifyScannedSafetyNumber failed:', err);
      setQrError(t('safety.qrMismatch'));
    }
  };

  const handleScannerUnavailable = (reason: string) => {
    setQrError(t('safety.qrCameraUnavailable') + (reason ? ` (${reason})` : ''));
  };

  const handleCopy = async () => {
    if (!entry.safetyNumber) return;
    try {
      await navigator.clipboard.writeText(formatSafetyNumberFull(entry.safetyNumber));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API may be unavailable (insecure context). Best-effort.
    }
  };

  const handleMarkVerified = () => {
    markContactVerified(entry.userId);
    setCurrentStatus('verified');
    onStatusChange?.('verified');
  };

  const handleAcceptChangedKey = () => {
    if (!entry.identityPubBase64) return;
    const newStatus = acceptChangedIdentity(entry.userId, entry.identityPubBase64);
    setCurrentStatus(newStatus);
    onStatusChange?.(newStatus);
  };

  const isChanged = currentStatus === 'changed';
  const isVerified = currentStatus === 'verified';

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Safety number</DialogTitle>
          <DialogDescription>
            {t('safety.compareHint')}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-2">
          {/* Contact header */}
          <div className="flex items-center gap-3">
            <Avatar className="h-12 w-12">
              <AvatarImage src={entry.avatar} alt={entry.username} />
              <AvatarFallback>{entry.username.charAt(0).toUpperCase()}</AvatarFallback>
            </Avatar>
            <div className="min-w-0">
              <p className="font-medium truncate">{entry.displayName || entry.username}</p>
              <p className="text-xs text-muted-foreground truncate">@{entry.username}</p>
            </div>
          </div>

          {entry.safetyNumber ? (
            <>
              {/* Full safety number (manual comparison path) */}
              <div className="bg-muted rounded-lg p-4 font-mono text-sm break-all text-center tracking-wide select-all">
                {formatSafetyNumberFull(entry.safetyNumber)}
              </div>

              {/* ==================== QR verification (feature 2026-12-23) ==================== */}
              <div className="grid grid-cols-2 gap-2">
                <Button
                  variant="outline"
                  onClick={() => { setShowQr(v => !v); setQrError(null); }}
                  disabled={!scannable}
                >
                  <QrCode className="h-4 w-4" aria-hidden="true" />
                  {showQr ? t('safety.qrHide') : t('safety.qrShow')}
                </Button>
                <Button variant="outline" onClick={() => { setQrError(null); setScannerOpen(true); }}>
                  <ScanLine className="h-4 w-4" aria-hidden="true" />
                  {t('safety.qrScan')}
                </Button>
              </div>

              {showQr && scannable && (
                <div className="flex flex-col items-center gap-2">
                  <SafetyNumberQr scannable={scannable} />
                  <p className="text-xs text-muted-foreground text-center">
                    {t('safety.qrShowHint')}
                  </p>
                </div>
              )}

              {qrError && (
                <div className="flex items-start gap-2 text-sm text-destructive bg-destructive/10 p-2 rounded">
                  <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" aria-hidden="true" />
                  <span>{qrError}</span>
                </div>
              )}

              {/* Action buttons */}
              <div className="flex gap-2">
                <Button variant="outline" className="flex-1" onClick={handleCopy}>
                  {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
                  {copied ? t('messages.copied') : t('message.action.copy')}
                </Button>
                {!isVerified && !isChanged && (
                  <Button className="flex-1" onClick={handleMarkVerified}>
                    <ShieldCheck className="h-4 w-4" />
                    {t('common.confirm')}
                  </Button>
                )}
                {isChanged && (
                  <Button className="flex-1" onClick={handleAcceptChangedKey}>
                    <RotateCw className="h-4 w-4" />
                    {t('safety.confirmNewKey')}
                  </Button>
                )}
              </div>

              {/* Verified badge */}
              {isVerified && (
                <div className="flex items-center gap-2 text-sm text-success">
                  <ShieldCheck className="h-4 w-4" />
                  {t('safety.verified')}
                </div>
              )}

              {/* Identity-changed warning */}
              {isChanged && (
                <div className="flex items-start gap-2 text-sm text-warning bg-warning/10 p-2 rounded">
                  <ShieldAlert className="h-4 w-4 mt-0.5 shrink-0" />
                  <span>
                    {t('safety.keyChanged')}
                  </span>
                </div>
              )}
            </>
          ) : (
            <div className="text-center py-4 space-y-1">
              <AlertTriangle className="h-8 w-8 mx-auto text-muted-foreground" />
              <p className="text-sm text-muted-foreground">
                {t('safety.noKeyTitle')}
              </p>
              <p className="text-xs text-muted-foreground">
                {t('safety.noKeyHint')}
              </p>
            </div>
          )}
        </div>

        {/* QR scanner (feature 2026-12-23) */}
        <SafetyNumberScanner
          open={scannerOpen}
          onOpenChange={setScannerOpen}
          onScanned={(payload) => { void handleScanned(payload); }}
          onUnavailable={handleScannerUnavailable}
        />
      </DialogContent>
    </Dialog>
  );
}

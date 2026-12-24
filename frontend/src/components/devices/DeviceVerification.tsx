/**
 * DeviceVerification Component
 *
 * UI for verifying new devices with 6-digit code, with a one-time backup
 * code fallback (P0-1 audit iter44: rescue path when no verified device
 * is online — e.g. after losing the only browser profile).
 *
 * @module components/devices/DeviceVerification
 */

import { AlertTriangle, CheckCircle2, KeyRound, RefreshCw, X } from 'lucide-react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useDevices } from '@/hooks/use-devices';
import { t, tPlural } from '@/i18n';
import { verifyDeviceWithBackupCode } from '@/services/devices';

// ==================== Types ====================

export interface DeviceVerificationProps {
  userId: string;
  deviceId: string;
  onVerified: () => void;
  onCancel?: () => void;
}

// ==================== Component ====================

export function DeviceVerification({
  userId: _userId,
  deviceId,
  onVerified,
  onCancel,
}: DeviceVerificationProps) {
  const [code, setCode] = React.useState('');
  const [isLoading, setIsLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [isResending, setIsResending] = React.useState(false);
  const [resendCountdown, setResendCountdown] = React.useState(60);  // 60 секунд cooldown
  const [, setHasRequestedCode] = React.useState(false);
  const { verifyDevice, generateVerificationCode } = useDevices({ autoLoad: false });

  // Фолбэк: одноразовый резервный код (P0-1)
  const [backupMode, setBackupMode] = React.useState(false);
  const [backupCode, setBackupCode] = React.useState('');
  const [isBackupLoading, setIsBackupLoading] = React.useState(false);
  const [backupError, setBackupError] = React.useState<string | null>(null);

  // Ref to track if initial code request has been attempted
  const initialRequestRef = React.useRef(false);

  // Countdown timer for resend
  React.useEffect(() => {
    if (resendCountdown > 0) {
      const timer = setTimeout(() => {
        setResendCountdown(prev => prev - 1);
      }, 1000);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [resendCountdown]);

  const handleVerify = async () => {
    if (isLoading || code.length !== 6) return;

    setIsLoading(true);
    setError(null);

    try {
      const result = await verifyDevice(deviceId, code);

      if (result.verified) {
        onVerified();
      } else {
        // Показываем оставшиеся попытки
        if (result.attemptsRemaining !== undefined) {
          setError(
            t('deviceVerification.attemptsRemaining', {
              message: result.message || t('deviceVerification.invalidCode'),
              count: result.attemptsRemaining,
            }),
          );
        } else {
          setError(result.message || t('deviceVerification.invalidCode'));
        }
        setCode('');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : t('deviceVerification.verifyFailed'));
    } finally {
      setIsLoading(false);
    }
  };

  const handleResendCode = async (isAuto = false) => {
    if (!isAuto && (isResending || resendCountdown > 0)) {
      return;
    }

    setIsResending(true);
    setError(null);

    try {
      const result = await generateVerificationCode(deviceId);

      // Если вернулся retryAfter - используем его для таймера
      if (result.retryAfter) {
        setResendCountdown(result.retryAfter);
      } else {
        setResendCountdown(60);  // Стандартный cooldown 60 секунд
      }
    } catch (err) {
      console.error('[DeviceVerification] generateVerificationCode error:', err);
      // Try to extract retryAfter from structured error response first,
      // then fall back to regex parsing of the error message.
      const structured = err as { retryAfter?: number; data?: { retryAfter?: number } };
      const retryAfter = structured.retryAfter ?? structured.data?.retryAfter;
      if (retryAfter && typeof retryAfter === 'number') {
        setResendCountdown(retryAfter);
      // eslint-disable-next-line local/no-cyrillic-outside-dictionary -- матчинг текста ошибки от СЕРВЕРА («повторите через N сек»), не строка UI; уйдёт при структурных ошибках бэкенда
      } else if (err instanceof Error && err.message.includes('через')) {
        // Регэксп по серверному сообщению (не строка UI — правилом не ловится)
        const match = err.message.match(/через (\d+)/);
        if (match && match[1]) {
          setResendCountdown(parseInt(match[1], 10));
        }
      }
      // P0-3: серверный ответ «нет онлайн-устройств» — человекочитаемое
      // объяснение с путём решения вместо сырой технической строки.
      const rawMessage = err instanceof Error ? err.message : '';
      if (rawMessage.includes('No verified devices online')) {
        setError(t('deviceVerification.noDevicesOnline'));
      } else {
        setError(rawMessage || t('deviceVerification.sendFailed'));
      }
      initialRequestRef.current = false;
    } finally {
      setIsResending(false);
    }
  };

  // Auto-request verification code on mount (first time only)
  React.useEffect(() => {
    if (!initialRequestRef.current && deviceId) {
      initialRequestRef.current = true;
      setHasRequestedCode(true);
      void handleResendCode(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceId]);

  const handleVerifyBackupCode = async () => {
    const normalized = backupCode.replace(/[\s-]/g, '');
    if (isBackupLoading || normalized.length !== 10) return;

    setIsBackupLoading(true);
    setBackupError(null);

    try {
      const result = await verifyDeviceWithBackupCode(deviceId, backupCode);
      if (result.verified) {
        onVerified();
      } else {
        setBackupError(t('deviceVerification.backupCodeInvalid'));
        setBackupCode('');
      }
    } catch {
      setBackupError(t('deviceVerification.backupCodeInvalid'));
      setBackupCode('');
    } finally {
      setIsBackupLoading(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      void handleVerify();
    }
  };

  const handleBackupKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      void handleVerifyBackupCode();
    }
  };

  const handleCodeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    // Only allow numeric characters and limit to 6 digits
    const numericValue = e.target.value.replace(/\D/g, '').slice(0, 6);
    setCode(numericValue);
  };

  const handleBackupCodeChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    // Алфавит бэкап-кодов + дефис; максимум 12 символов (XXXXX-XXXXX)
    const value = e.target.value.toUpperCase().replace(/[^0-9A-Z-]/g, '').slice(0, 12);
    setBackupCode(value);
  };

  return (
    <Card className="w-full max-w-md mx-auto">
      <CardHeader className="text-center">
        <CardTitle className="text-xl">{t('deviceVerification.title')}</CardTitle>
        <CardDescription>
          {backupMode ? t('deviceVerification.backupCodeHint') : t('deviceVerification.description')}
        </CardDescription>
      </CardHeader>

      <CardContent className="space-y-4">
        {backupMode ? (
          <>
            {/* Backup code input (P0-1: rescue path) */}
            <div className="space-y-2">
              <Label htmlFor="backup-code-input" className="text-left">
                {t('deviceVerification.backupCodeLabel')}
              </Label>
              <div className="relative">
                <KeyRound className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" aria-hidden="true" />
                <Input
                  id="backup-code-input"
                  type="text"
                  value={backupCode}
                  onChange={handleBackupCodeChange}
                  onKeyDown={handleBackupKeyDown}
                  placeholder={t('deviceVerification.backupCodePlaceholder')}
                  maxLength={12}
                  disabled={isBackupLoading}
                  autoComplete="off"
                  className="pl-10 text-center text-lg tracking-widest h-12"
                />
              </div>
            </div>

            {backupError && (
              <div className="p-3 rounded-md border border-destructive/30 bg-destructive/10" role="alert">
                <p className="text-sm font-medium text-destructive flex items-center gap-1">
                  <AlertTriangle className="w-4 h-4" aria-hidden="true" />
                  {backupError}
                </p>
              </div>
            )}

            <Button
              onClick={handleVerifyBackupCode}
              disabled={isBackupLoading || backupCode.replace(/[\s-]/g, '').length !== 10}
              className="w-full"
            >
              {isBackupLoading && <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />}
              {isBackupLoading ? t('deviceVerification.backupCodeVerifying') : t('deviceVerification.backupCodeSubmit')}
            </Button>

            <Button
              variant="ghost"
              onClick={() => { setBackupMode(false); setBackupError(null); }}
              className="w-full"
            >
              {t('deviceVerification.backToCode')}
            </Button>
          </>
        ) : (
          <>
            {/* Code Input */}
            <div className="space-y-2">
              <Label htmlFor="verification-code-input" className="sr-only">
                {t('deviceVerification.description')}
              </Label>
              <Input
                id="verification-code-input"
                type="text"
                inputMode="numeric"
                value={code}
                onChange={handleCodeChange}
                onKeyDown={handleKeyDown}
                placeholder="123456"
                maxLength={6}
                disabled={isLoading}
                className="text-center text-2xl tracking-widest h-12"
              />

              {code.length > 0 && code.length < 6 && (
                <p className="text-sm text-muted-foreground flex items-center gap-1">
                  <AlertTriangle className="w-4 h-4" aria-hidden="true" />
                  {t('deviceVerification.codeIncomplete')}
                </p>
              )}
            </div>

            {/* Error Message */}
            {error && (
              <div className="p-3 rounded-md border border-destructive/30 bg-destructive/10" role="alert">
                <p className="text-sm font-medium text-destructive flex items-center gap-1">
                  <AlertTriangle className="w-4 h-4" aria-hidden="true" />
                  {error}
                </p>
              </div>
            )}

            {/* Action Buttons */}
            <div className="space-y-2">
              <Button
                onClick={handleVerify}
                disabled={isLoading || code.length !== 6}
                className="w-full"
              >
                {isLoading ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />
                    {t('deviceVerification.checking')}
                  </>
                ) : (
                  t('deviceVerification.submit')
                )}
              </Button>

              <Button
                variant="outline"
                onClick={() => handleResendCode(false)}
                disabled={isResending || resendCountdown > 0}
                className="w-full"
              >
                {isResending ? (
                  <>
                    <RefreshCw className="w-4 h-4 animate-spin" aria-hidden="true" />
                    {t('deviceVerification.resending')}
                  </>
                ) : resendCountdown > 0 ? (
                  tPlural('deviceVerification.resendIn', resendCountdown)
                ) : (
                  t('deviceVerification.resend')
                )}
              </Button>

              {/* P0-1: путь спасения резервным кодом */}
              <Button
                variant="ghost"
                onClick={() => { setBackupMode(true); setError(null); }}
                className="w-full"
              >
                <KeyRound className="w-4 h-4" aria-hidden="true" />
                {t('deviceVerification.useBackupCode')}
              </Button>

              {onCancel && (
                <Button
                  variant="ghost"
                  onClick={onCancel}
                  className="w-full"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                  {t('common.cancel')}
                </Button>
              )}
            </div>

            {/* Instructions */}
            <div className="p-3 rounded-md border border-primary/30 bg-primary/10">
              <p className="text-xs text-primary flex items-start gap-1">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                {t('deviceVerification.hint')}
              </p>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

export default DeviceVerification;

/**
 * SessionsPanel — панель «Активные сессии» (privacy audit P1-4).
 *
 * Раздел Настройки → Безопасность: показывает все активные сессии
 * (refresh-токены) с обогащением устройством, помечает текущую,
 * позволяет отозвать любую удалённую сессию. Бэкенд-API был готов
 * (GET/DELETE /auth/sessions), UI раньше был заглушкой opacity-50.
 *
 * @module components/settings/SessionsPanel
 */

import { Globe, Loader2, Monitor, RefreshCw, Smartphone } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { t, tPlural } from '@/i18n';
import { formatRelativeEventDate } from '@/lib/datetime';
import { type ActiveSession,getActiveSessions, revokeSession } from '@/services/sessions';

function getSessionIcon(type: string | null): typeof Monitor {
  switch ((type ?? '').toLowerCase()) {
    case 'mobile':
    case 'phone':
    case 'ios':
    case 'android':
      return Smartphone;
    case 'web':
    case 'browser':
      return Globe;
    default:
      return Monitor;
  }
}

function SessionRow({
  session,
  onRevoke,
  revokingId,
}: {
  session: ActiveSession;
  onRevoke: (session: ActiveSession) => void;
  revokingId: string | null;
}) {
  const Icon = getSessionIcon(session.deviceType);
  const isRevoking = revokingId === session.id;
  const [confirming, setConfirming] = useState(false);

  const name = session.deviceName ?? t('settings.sessions.unknownDevice');

  return (
    <div
      className={`flex items-center gap-3 p-3 rounded-md border transition-colors ${
        session.isCurrent ? 'border-primary bg-primary/10' : 'border-border hover:bg-muted/50'
      }`}
    >
      <div
        className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
          session.isCurrent ? 'bg-primary/20' : 'bg-muted'
        }`}
      >
        <Icon
          className={`w-5 h-5 ${session.isCurrent ? 'text-primary' : 'text-muted-foreground'}`}
          aria-hidden="true"
        />
      </div>

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2 flex-wrap">
          <h4 className="text-sm font-medium truncate">{name}</h4>
          {session.isCurrent && (
            <Badge variant="secondary" className="text-xs bg-primary/20 text-primary shrink-0">
              {t('settings.sessions.current')}
            </Badge>
          )}
        </div>
        <p className="text-xs text-muted-foreground truncate mt-0.5">
          {session.lastSeen
            ? t('settings.sessions.lastActivity', {
                when: formatRelativeEventDate(session.lastSeen),
              })
            : t('settings.sessions.created', {
                when: formatRelativeEventDate(session.createdAt),
              })}
        </p>
      </div>

      {!session.isCurrent &&
        (confirming ? (
          <div className="flex items-center gap-2 shrink-0">
            <Button
              variant="destructive"
              size="sm"
              onClick={() => onRevoke(session)}
              disabled={isRevoking}
            >
              {isRevoking && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
              {t('settings.sessions.revokeConfirm')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setConfirming(false)}
              disabled={isRevoking}
            >
              {t('common.cancel')}
            </Button>
          </div>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            className="text-destructive hover:text-destructive hover:bg-destructive/10 shrink-0"
            onClick={() => setConfirming(true)}
          >
            {t('settings.sessions.revoke')}
          </Button>
        ))}
    </div>
  );
}

export function SessionsPanel() {
  const [sessions, setSessions] = useState<ActiveSession[] | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setIsLoading(true);
    setLoadFailed(false);
    try {
      const response = await getActiveSessions();
      setSessions(response.sessions);
    } catch {
      setSessions(null);
      setLoadFailed(true);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleRevoke = async (session: ActiveSession) => {
    setRevokingId(session.id);
    try {
      await revokeSession(session.id);
      setSessions((prev) => prev?.filter((s) => s.id !== session.id) ?? null);
      toast.success(t('settings.sessions.revoked'));
    } catch {
      toast.error(t('settings.sessions.revokeFailed'));
    } finally {
      setRevokingId(null);
    }
  };

  const sorted = [...(sessions ?? [])].sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent));

  return (
    <div className="p-3 rounded-md border border-border">
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="min-w-0">
          <h4 className="text-sm font-medium">{t('settings.sessions.title')}</h4>
          <p className="text-xs text-muted-foreground truncate">
            {isLoading
              ? t('settings.sessions.loading')
              : sessions !== null
                ? tPlural('settings.sessions.count', sessions.length)
                : t('settings.sessions.unavailable')}
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          className="h-8 w-8 p-0 shrink-0"
          onClick={() => void refresh()}
          disabled={isLoading}
          aria-label={t('settings.sessions.refresh')}
        >
          {isLoading ? (
            <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
          ) : (
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
          )}
        </Button>
      </div>

      {loadFailed ? (
        <p className="text-xs text-muted-foreground py-2">{t('settings.sessions.unavailable')}</p>
      ) : isLoading ? (
        <div className="space-y-2" aria-busy="true">
          <div className="h-16 rounded-md bg-muted/60 animate-pulse" />
          <div className="h-16 rounded-md bg-muted/60 animate-pulse" />
        </div>
      ) : (
        <div className="space-y-2">
          {sorted.map((session) => (
            <SessionRow
              key={session.id}
              session={session}
              onRevoke={handleRevoke}
              revokingId={revokingId}
            />
          ))}
        </div>
      )}
    </div>
  );
}

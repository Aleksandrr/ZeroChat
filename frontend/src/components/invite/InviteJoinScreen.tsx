/**
 * Экран вступления в группу по инвайт-ссылке — /invite/$code.
 *
 * Бэкенд GET /chats/invite/:code выполняет вступление (или отвечает
 * «уже участник» / «нужен апрув») — отдельного preview-эндпоинта нет,
 * поэтому имя группы появляется только после нажатия «Присоединиться».
 *
 * E2EE: новый участник расшифровывает сообщения с момента вступления —
 * каждая групповая отправка несёт SKDM инлайн (chat-send-message.ts),
 * история до вступления ему не доступна by design.
 *
 * СБРОЧНО-НЕЗАВИСИМЫЙ (RULES.md §10.2): экран собран на нативных
 * элементах с дизайн-токенами проекта вместо ui/Button/ui/Card/lucide —
 * четвёртый ленивый импортер shared-кита заставлял rolldown выносить
 * кластер (button/cn/lazyRouteComponent) из entry в preloaded-чанки
 * (+2 КБ к initial JS сверх капа). Классы зеркалят дефолты Button/Card.
 *
 * Роутер-агностичен: навигацию получает колбэками из routes/invite.$code.tsx.
 */
import { useCallback, useState } from 'react';

import { t } from '@/i18n';
import { joinByInvite } from '@/services/chat';
import { ChatError } from '@/services/chat-errors';

type JoinState =
  | { status: 'idle' }
  | { status: 'joining' }
  | { status: 'joined'; chatId: string; chatName: string; alreadyMember: boolean }
  | { status: 'approval'; chatName?: string }
  | { status: 'error'; kind: 'invalid' | 'expired' | 'failed' };

export interface InviteJoinScreenProps {
  inviteCode: string;
  /** Открыть вступленный чат (навигация живёт в роут-файле). */
  onOpenChat: (chatId: string) => void;
  /** Вернуться на главный экран. */
  onHome: () => void;
}

/** Классы-зеркала ui/button: default и ghost варианты. */
const BTN_PRIMARY =
  'inline-flex w-full items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium ' +
  'h-10 px-4 py-2 bg-primary text-primary-foreground transition-colors ' +
  'hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ' +
  'disabled:pointer-events-none disabled:opacity-50';
const BTN_GHOST =
  'inline-flex w-full items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium ' +
  'h-10 px-4 py-2 text-foreground transition-colors ' +
  'hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export function InviteJoinScreen({ inviteCode, onOpenChat, onHome }: InviteJoinScreenProps) {
  const [state, setState] = useState<JoinState>({ status: 'idle' });

  const handleJoin = useCallback(async () => {
    setState({ status: 'joining' });
    try {
      const result = await joinByInvite(inviteCode);
      const data = result.data;

      if (data.requiresApproval) {
        setState({ status: 'approval', chatName: data.chatName });
        return;
      }

      setState({
        status: 'joined',
        chatId: data.chatId,
        chatName: data.chatName,
        alreadyMember: !data.isNewChat,
      });
    } catch (err) {
      const errorCode = err instanceof ChatError ? err.code : undefined;
      if (errorCode === 'INVALID_INVITE' || errorCode === 'GROUP_NOT_FOUND') {
        setState({ status: 'error', kind: 'invalid' });
      } else if (errorCode === 'INVITE_EXPIRED') {
        setState({ status: 'error', kind: 'expired' });
      } else {
        setState({ status: 'error', kind: 'failed' });
      }
    }
  }, [inviteCode]);

  return (
    <div className="min-h-screen flex items-center justify-center bg-background theme-transition p-4 sm:p-6">
      <div className="w-full max-w-md rounded-xl border bg-card/80 text-card-foreground shadow-xl backdrop-blur-sm">
        <div className="flex flex-col items-center gap-3 p-6 text-center border-b">
          <div className="w-12 h-12 rounded-lg bg-primary/10 flex items-center justify-center">
            <span className="text-xl font-bold text-primary" aria-hidden="true">
              @
            </span>
          </div>
          <h1 className="text-xl font-semibold leading-none">{t('chat.invite.title')}</h1>
        </div>

        <div className="p-6 space-y-4">
          {state.status === 'idle' && (
            <>
              <p className="text-sm text-muted-foreground">{t('chat.invite.description')}</p>
              <button type="button" className={BTN_PRIMARY} onClick={() => void handleJoin()}>
                {t('chat.invite.join')}
              </button>
              <button type="button" className={BTN_GHOST} onClick={onHome}>
                {t('chat.invite.home')}
              </button>
            </>
          )}

          {state.status === 'joining' && (
            <p className="py-6 text-center text-sm text-muted-foreground" aria-live="polite">
              {t('chat.invite.joining')}
            </p>
          )}

          {state.status === 'joined' && (
            <>
              <p className="rounded-lg bg-success/10 p-3 text-sm">
                {state.alreadyMember
                  ? t('chat.invite.alreadyMember', { name: state.chatName })
                  : t('chat.invite.joined', { name: state.chatName })}
              </p>
              <button type="button" className={BTN_PRIMARY} onClick={() => onOpenChat(state.chatId)}>
                {t('chat.invite.openChat')}
              </button>
            </>
          )}

          {state.status === 'approval' && (
            <>
              <p className="rounded-lg bg-muted/50 p-3 text-sm">
                {state.chatName
                  ? t('chat.invite.approvalDesc', { name: state.chatName })
                  : t('chat.invite.approvalPending')}
              </p>
              <button type="button" className={BTN_GHOST} onClick={onHome}>
                {t('chat.invite.home')}
              </button>
            </>
          )}

          {state.status === 'error' && (
            <>
              <p className="text-sm text-destructive" role="alert">
                {state.kind === 'invalid'
                  ? t('chat.invite.invalid')
                  : state.kind === 'expired'
                    ? t('chat.invite.expired')
                    : t('chat.invite.failed')}
              </p>
              <button type="button" className={BTN_GHOST} onClick={onHome}>
                {t('chat.invite.home')}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

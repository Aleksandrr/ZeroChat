import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router';

import { InviteJoinScreen } from '@/components/invite/InviteJoinScreen';
import { BASE_PATH } from '@/lib/config/urls';
import { setPendingReturnUrl } from '@/services/auth/return-url';

export const Route = createFileRoute('/invite/$code')({
  beforeLoad: async ({ context, location }) => {
    // Словарные фичи экрана — ленивый чанк до рендера (§10.2 сплит)
    await import('@/i18n/register-features');
    const { isAuthenticated } = context;
    if (!isAuthenticated) {
      // Deep-link (инвайт): вернуть пользователя на ссылку после логина —
      // AuthPage забирает путь через consumePendingReturnUrl(). Router-путь
      // не включает basepath деплоя — восстанавливаем его вручную.
      setPendingReturnUrl(`${BASE_PATH}${location.pathname.replace(/^\//, '')}`);
      throw redirect({ to: '/auth' });
    }
    // Гарды «сессия истекла» и «устройство требует верификации» тут
    // сознательно НЕ дублируются (#63): экран транзиентный, а следующие
    // роуты (/chat/$chatId, /) держат свои гарды — флоу сходится к
    // верификации без лишнего кода в этом чанке.
  },
  component: InviteRoutePage,
});

/** Обновить список чатов без импорта contexts-кластера: ChatContext
 *  слушает событие и делает invalidate + loadChats(true) — тот же
 *  паттерн, что у group-message-handler (бюджет §10.2). */
function refreshChatList(): void {
  window.dispatchEvent(new CustomEvent('zerochat:sync-complete'));
}

function InviteRoutePage() {
  const { code } = Route.useParams();
  const navigate = useNavigate();

  return (
    <InviteJoinScreen
      inviteCode={code}
      // Роут /chat/$chatId сам догрузит чат по REST (GET /chats/:chatId),
      // даже если список ещё не догнал.
      onOpenChat={(chatId) => {
        refreshChatList();
        void navigate({ to: '/chat/$chatId', params: { chatId } });
      }}
      onHome={() => {
        refreshChatList();
        void navigate({ to: '/' });
      }}
    />
  );
}

/**
 * Presence privacy (аудит приватности P1-6, итерация #56).
 *
 * `showOnlineStatus=false` — пользователь скрыл свой статус. WS-broadcast
 * присутствия подавлялся и раньше (presence-handlers.ts), но REST-поверхности
 * (списки чатов, детали чата, group-info, поиск пользователей, профиль
 * /users/:id) отдавали сырые `users.status`/`users.lastSeen` — тумблер
 * «Статус онлайн» на них не действовал.
 *
 * Единая точка нормализации: всё, что покидает сервер о ДРУГИХ
 * пользователях, проходит через visiblePresence(). Скрытый статус
 * неотличим от «офлайн, время неизвестно». Собственные данные
 * (свои сессии, /auth/me) нормализацией не трогаются.
 *
 * Write-side (ws/auth/index.ts): при скрытом статусе не обновляется
 * users.lastSeen — БД не накапливает temporal-след активности.
 */

/** Минимум полей Prisma-юзера для вычисления видимого присутствия. */
export interface PresenceSource {
  /** Prisma UserStatus enum ('ONLINE' | 'OFFLINE' | 'AWAY'). */
  status: string;
  lastSeen?: Date | null;
  showOnlineStatus?: boolean | null;
}

export interface VisiblePresence {
  status: 'online' | 'offline' | 'away';
  lastSeen: string | null;
}

/**
 * Видимое присутствие пользователя для других участников.
 * showOnlineStatus === false → 'offline' без lastSeen (нет оракула
 * «когда был в сети»).
 */
export function visiblePresence(user: PresenceSource): VisiblePresence {
  if (user.showOnlineStatus === false) {
    return { status: 'offline', lastSeen: null };
  }
  return {
    status: user.status.toLowerCase() as VisiblePresence['status'],
    lastSeen: user.lastSeen?.toISOString() ?? null,
  };
}

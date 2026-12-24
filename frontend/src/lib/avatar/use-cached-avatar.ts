/**
 * Read-fallback хук для аватарок (директива 2026-09-22: клиентский кеш).
 *
 * Свежее значение из API всегда приоритетно; кеш подключается только
 * когда fresh-значение неизвестно. Попутно выполняет write-through.
 *
 * Семантика fresh-значения (тройная, выверена по фактическим ответам API):
 *  - непустая строка  → аватарка есть: сохранить в кеш, вернуть её;
 *  - null / ''        → аватарки НЕТ (сервер ответил явно): чистим кеш,
 *                       возвращаем null — сток не должен показывать
 *                       удалённую аватарку;
 *  - undefined        → поле не приехало (ответ в полёте / частичный
 *                       WS-патч): возвращаем последнюю закешированную.
 */

import { useEffect, useState } from 'react';

import { type AvatarKind,cacheAvatar, getCachedAvatar } from './avatar-cache';

/**
 * Вернуть аватарку для отображения с fallback'ом на локальный кеш.
 * Синхронно возвращает fresh, когда он есть (без async-скачков).
 */
export function useCachedAvatarFallback(
  kind: AvatarKind,
  entityId: string | undefined,
  fresh: string | null | undefined,
): string | null {
  const [cached, setCached] = useState<string | null>(null);

  useEffect(() => {
    if (!entityId) {
      setCached(null);
      return;
    }

    let active = true;

    if (typeof fresh === 'string' && fresh !== '') {
      // Write-through + мгновенный ответ.
      void cacheAvatar(kind, entityId, fresh);
      setCached(fresh);
      return;
    }

    if (fresh === null || fresh === '') {
      // Явное «аватарки нет» — кеш не должен протухать.
      void cacheAvatar(kind, entityId, null);
      setCached(null);
      return;
    }

    // undefined — не знаем: тянем последнюю известную из кеша.
    void getCachedAvatar(kind, entityId).then(value => {
      if (active) setCached(value);
    });

    return () => {
      active = false;
    };
  }, [kind, entityId, fresh]);

  if (typeof fresh === 'string' && fresh !== '') return fresh;
  if (fresh === null || fresh === '') return null;
  return cached;
}

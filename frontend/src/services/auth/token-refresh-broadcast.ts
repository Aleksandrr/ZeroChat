/**
 * Cross-tab sync for the token refresh manager (BroadcastChannel wrapper).
 * Decomposed from services/auth/token-refresh.ts (RULES.md §1.11).
 */

import { uuid } from '@/lib/utils/uuid';

import type { TokenRefreshHandlers } from './token-refresh-types';

/**
 * Messages exchanged between tabs over the `auth:token-refresh` channel.
 */
interface RefreshBroadcastMessage {
  type: string;
  sourceTabId: string;
  payload: Record<string, unknown>;
  timestamp: number;
}

/**
 * TabRefreshBroadcast — синхронизация refresh-состояния между вкладками.
 *
 * Каждая вкладка получает уникальный tabId; события от собственной вкладки
 * игнорируются. Handlers читаются через геттер НА МОМЕНТ события — менеджер
 * может заменить их через setHandlers уже после создания канала. Если
 * BroadcastChannel не поддерживается — деградация тихо, каждая вкладка
 * refresh'ит самостоятельно.
 */
export class TabRefreshBroadcast {
  private channel: BroadcastChannel | null = null;
  private readonly tabId = uuid();

  constructor(getHandlers: () => TokenRefreshHandlers) {
    try {
      this.channel = new BroadcastChannel('auth:token-refresh');

      this.channel.onmessage = (event: MessageEvent<RefreshBroadcastMessage>) => {
        const { type, sourceTabId, payload } = event.data;

        // Игнорируем события от своей вкладки
        if (sourceTabId === this.tabId) return;

        const handlers = getHandlers();
        switch (type) {
          case 'auth:token-refreshed':
            // Токен обновлён в другой вкладке
            handlers.onTokenRefreshed?.(payload['newToken'] as string);
            break;

          case 'auth:refresh-failed':
            // Refresh не удался в другой вкладке
            handlers.onRefreshFailed?.(new Error(String(payload['error'])));
            handlers.onRedirectToLogin?.();
            break;
        }
      };
    } catch {
      // BroadcastChannel not supported, will use localStorage fallback
    }
  }

  /** Идентификатор текущей вкладки (для диагностики/тестов). */
  get id(): string {
    return this.tabId;
  }

  /** Отправка события другим вкладкам (no-op без канала). */
  post(type: string, payload: Record<string, unknown>): void {
    if (!this.channel) return;

    this.channel.postMessage({
      type,
      sourceTabId: this.tabId,
      payload,
      timestamp: Date.now(),
    });
  }

  /** Закрыть канал (вызывается при stop менеджера). */
  close(): void {
    this.channel?.close();
    this.channel = null;
  }
}

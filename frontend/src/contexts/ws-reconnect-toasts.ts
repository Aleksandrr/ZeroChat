// frontend/src/contexts/ws-reconnect-toasts.ts
import { useEffect } from 'react';

import { toast } from '@/components/ui/toast';
import { t } from '@/i18n';
import type { WebSocketClientInterface, WorkerWebSocketClient } from '@/lib/websocket';

/**
 * F2-тосты цикла реконнекта для worker-режима (итерация #51, план 005 E2).
 *
 * SharedWorker крутит СВОЙ цикл реконнекта (workers/websocket.worker.ts)
 * и сообщает о нём только событиями — в отличие от прямого пути, где тосты
 * показывает ReconnectManager (lib/websocket/reconnect.ts). До этой правки
 * события «reconnecting» из воркера никто не слушал: в боевом режиме
 * (Chrome, USE_SHARED_WORKLER) пользователь не видел ни «Переподключение…»,
 * ни «Подключение восстановлено».
 *
 * Правила те же, что в прямом пути:
 *  - первая попытка тихая (кратковременные сбои не спамят тостами);
 *  - «Подключение восстановлено» — один раз после реального сбоя
 *    (было соединение → пропало → вернулось); первичный коннект приложения
 *    тостом не отмечается.
 *
 * Прямой путь (WebSocketConnection) метод onReconnecting не реализует,
 * поэтому дублей тостов нет — хук просто бездействует вне worker-режима.
 */
export function useReconnectToasts(ws: WebSocketClientInterface): void {
  const workerClient = ws as Partial<Pick<WorkerWebSocketClient, 'onReconnecting'>>;
  const isWorkerMode = typeof workerClient.onReconnecting === 'function';

  // «Переподключение… / Попытка N» — со второй попытки.
  useEffect(() => {
    if (!isWorkerMode) return;
    return workerClient.onReconnecting!((attempt: number) => {
      if (attempt > 1) {
        toast.info(t('ws.reconnecting'), t('ws.reconnectAttempt', { number: attempt }));
      }
    });
  }, [isWorkerMode, workerClient]);

  // «Подключение восстановлено» — переход offline→online после сбоя.
  useEffect(() => {
    if (!isWorkerMode || !ws.subscribeToState) return;
    let prevConnected: boolean | null = null;
    let sawOutage = false;
    return ws.subscribeToState((newState: { isConnected: boolean }) => {
      if (prevConnected === true && !newState.isConnected) sawOutage = true;
      if (newState.isConnected && sawOutage) {
        sawOutage = false;
        toast.success(t('ws.reconnected'));
      }
      prevConnected = newState.isConnected;
    });
  }, [isWorkerMode, ws]);
}

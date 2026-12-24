/**
 * Tab<->worker wire protocol for the WebSocket SharedWorker.
 * Decomposed from websocket.worker.ts (RULES.md §1.11); re-exported from
 * the worker module for the stable import surface
 * (`@/workers/websocket.worker`).
 */

// ==================== Types ====================

/**
 * Message from tab to worker
 */
export type WorkerClientMessage =
  | { type: 'connect'; payload: { token: string; url: string } }
  | { type: 'disconnect' }
  | { type: 'send'; payload: { type: string; data: unknown } }
  | { type: 'subscribe'; payload: { eventTypes: string[] } }
  | { type: 'unsubscribe'; payload: { eventTypes: string[] } }
  | { type: 'get-state' }
  | { type: 'set-device-id'; payload: { deviceId: string } }
  // Шаг 5 lifecycle: update token without full reconnect (e.g. on token refresh)
  | { type: 'update-token'; payload: { token: string } };

/**
 * Message from worker to tab
 */
export type WorkerServerMessage =
  | { type: 'connected'; payload: { tabId: string } }
  | { type: 'disconnected'; payload: { reason?: string } }
  | { type: 'message'; payload: unknown }
  | { type: 'error'; payload: { code: string; message: string } }
  | { type: 'state'; payload: ConnectionState }
  | { type: 'reconnecting'; payload: { attempt: number; delay: number } };

/**
 * Connection state
 */
export interface ConnectionState {
  isConnected: boolean;
  isConnecting: boolean;
  lastError: Error | null;
  reconnectAttempts: number;
  deviceId: string | null;
}

/**
 * Tab connection info
 */
export interface TabConnection {
  port: MessagePort;
  tabId: string;
  subscriptions: Set<string>;
}

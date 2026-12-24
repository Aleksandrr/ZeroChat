/**
 * SharedWorker token-refresh push: keeps the worker's WS token current
 * across proactive/reactive JWT refreshes (BroadcastChannel + storage
 * event + same-tab polling fallback). Extracted from
 * WebSocketContext.tsx (RULES.md §1.11); logic preserved verbatim.
 */

import { useEffect, useRef } from 'react';

import type { WorkerWebSocketClient } from '@/lib/websocket';
import { getAccessToken } from '@/services/auth';

export function useWorkerTokenPush(
  useWorker: boolean,
  workerRef: React.RefObject<WorkerWebSocketClient | null>,
) {
  const lastPushedTokenRef = useRef<string | null>(null);

  useEffect(() => {
    if (!useWorker) {
      return;
    }
    const pushToken = (token: string) => {
      if (!token || token === lastPushedTokenRef.current) return;
      lastPushedTokenRef.current = token;
      workerRef.current?.updateToken(token);
    };

    // Initial push
    const initial = getAccessToken();
    if (initial) pushToken(initial);

    // 1. BroadcastChannel
    let bc: BroadcastChannel | null = null;
    try {
      bc = new BroadcastChannel('auth:token-refresh');
      bc.onmessage = (event: MessageEvent) => {
        const data = event.data as
          | { type?: string; payload?: { newToken?: string } }
          | undefined;
        if (data?.type === 'auth:token-refreshed' && data.payload?.newToken) {
          pushToken(data.payload.newToken);
        }
      };
    } catch {
      bc = null;
    }

    // 2. window 'storage' event
    const onStorage = (event: StorageEvent) => {
      if (event.key === 'access-token' && event.newValue) {
        pushToken(event.newValue);
      }
    };
    window.addEventListener('storage', onStorage);

    // 3. Same-tab polling fallback
    const interval = setInterval(() => {
      const t = getAccessToken();
      if (t) pushToken(t);
    }, 15000);

    return () => {
      bc?.close();
      window.removeEventListener('storage', onStorage);
      clearInterval(interval);
    };
  }, [useWorker, workerRef]);
}

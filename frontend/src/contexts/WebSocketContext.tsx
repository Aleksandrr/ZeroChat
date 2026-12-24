/**
 * WebSocketContext - WebSocket connection management
 * Provides WebSocket connection state and methods to React components
 * 
 * Supports two modes:
 * - Direct WebSocket (default) - each tab has its own connection
 * - Shared Worker - single connection shared across all tabs
 */

// Storage key for system chat ID
 import { useQueryClient } from '@tanstack/react-query';
   import type React from 'react';
import { createContext, useCallback, useContext, useEffect, useMemo,useRef, useState } from 'react';

   import { type CommandBus,createCommandBus } from '@/lib/command-bus';
import { resolveWsUrl, WS_URL } from '@/lib/config/urls';
import type { P2PSyncManager} from '@/lib/sync';
import type { SyncStatus } from '@/lib/sync';
import { uint8ArrayToBase64 } from '@/lib/utils/buffer';
import type {
  // Shared Worker support
  WorkerWebSocketClient} from '@/lib/websocket';
import {
  type ConnectionState,
  createWorkerClient,
  DEFAULT_WS_CONFIG,
  shouldUseSharedWorker,
  type WebSocketClientInterface,
  WebSocketConnection,
} from '@/lib/websocket';
import { getAccessToken, isTokenExpired,refreshTokens } from '@/services/auth';
 import { chatService } from '@/services/chat';

import { useAuth } from './AuthContext';
 import { useSignal } from './SignalContext';
import type { MessageHandler, WebSocketContextType } from './ws-context-types';
import { createDeviceVerificationHandler } from './ws-device-verification';
import { initP2PSyncManager } from './ws-p2p-sync';
import { useReconnectToasts } from './ws-reconnect-toasts';
import { createWsSubscriptionHelpers } from './ws-subscription-helpers';
import { useWorkerTokenPush } from './ws-token-refresh';

// ==================== Types ====================

export type { MessageHandler } from './ws-context-types';
export type { WebSocketContextType } from './ws-context-types';


// ==================== Context ====================

const WebSocketContext = createContext<WebSocketContextType | null>(null);

// ==================== Provider ====================

 export function WebSocketProvider({
   children,
 }: {
   children: React.ReactNode;
   onConnect?: () => void;
   onDisconnect?: () => void;
 }) {
   const { isAuthenticated, user } = useAuth();
   const signal = useSignal();
   const isSignalReady = signal.isInitialized;
   const getSignalDeviceId = signal.getDeviceId;
   const queryClient = useQueryClient();
  // Build the WebSocket URL from the centralized config: an absolute URL
  // (dev default) or a same-origin path expanded against the current page
  // location — works for localhost, LAN IP and domain deployments alike
  // (matches the backend's multi-origin CORS/CSRF allowlist).
  const wsUrl = useMemo(() => resolveWsUrl(WS_URL), []);

  // Determine if we should use Shared Worker mode
  const useWorker = useMemo(() => shouldUseSharedWorker(), []);

  // Get device ID from localStorage
  const getDeviceUuid = useCallback(() => localStorage.getItem('device-id'), []);

  // WebSocket connection instance (singleton) - for direct mode
  const wsRef = useRef<WebSocketConnection | null>(null);
  
  // Worker client instance - for Shared Worker mode
  const workerRef = useRef<WorkerWebSocketClient | null>(null);

  // P2P Sync Manager
  const p2pSyncRef = useRef<P2PSyncManager | null>(null);

  // Connection state
  const [state, setState] = useState<ConnectionState>({
    isConnected: false,
    isConnecting: false,
    lastError: null,
    reconnectAttempts: 0,
  });

  // Sync status state
  const [syncStatus, setSyncStatus] = useState<SyncStatus>({
    isSyncing: false,
    lastSyncAt: null,
    error: null,
    vectorClock: {},
    invitePhase: 'idle',
    transferProgress: null,
    transferPhase: 'idle',
  });

  // Command Bus state
  const [commandBus, setCommandBus] = useState<CommandBus | null>(null);
  const commandBusRef = useRef<CommandBus | null>(null);

  // Store unsubscribe functions
  const unsubsRef = useRef<(() => void)[]>([]);
  
  // Flag to prevent multiple invite attempts
  
  // Initialize WebSocket connection instance (direct mode only)
  const wsInstance = useMemo(() => {
    if (useWorker || wsRef.current) return null;
    return new WebSocketConnection({
      ...DEFAULT_WS_CONFIG,
      url: wsUrl,
      token: getAccessToken() || '',
      getToken: async () => {
        let token = localStorage.getItem('access-token') || '';
        if (!token || isTokenExpired(token)) {
          try {
            await refreshTokens();
            token = localStorage.getItem('access-token') || '';
          } catch {
            // Return whatever we have - will fail with 4002 and trigger logout
          }
        }
        return token;
      },
    });
  }, [useWorker, wsUrl]);

  if (!useWorker && !wsRef.current && wsInstance) {
    wsRef.current = wsInstance;
  }

  // Initialize Worker client (Shared Worker mode only)
  if (useWorker && !workerRef.current) {
    workerRef.current = createWorkerClient();
  }

  // Get the appropriate connection object based on mode
  const ws: WebSocketClientInterface = useWorker ? workerRef.current! : wsRef.current!;

  // F2 (worker mode): тосты реконнекта — см. ws-reconnect-toasts.ts.
  useReconnectToasts(ws);

  // CRITICAL FIX: mirror the connection object's state into React state.
  // `ws.isConnected` is a plain synchronous getter — it is NOT reactive, so
  // the previous context value (`isConnected: ws.isConnected` memoized on
  // itself) never re-rendered consumers after the socket actually opened:
  // the UI stayed on "Нет подключения..." forever even with a live socket.
  // Subscribing here makes every connect/disconnect/reconnect re-render.
  useEffect(() => {
    if (!ws?.subscribeToState) return;
    const unsubscribe = ws.subscribeToState((newState: ConnectionState) => {
      setState(newState);
    });
    return unsubscribe;
  }, [ws]);

  // Шаг 1 / Шаг 5 — Auto-connect WS when auth + Signal are ready.
  //
  // CRITICAL: prior to this change, nothing in the app actually called
  // `ws.connect()`. The WebSocketConnection / WorkerWebSocketClient were
  // constructed but never opened a socket, so the app ran without any
  // real-time transport. This effect triggers the connection as soon as
  // the user is authenticated AND Signal is initialized (Signal-Not-Ready
  // close codes would otherwise bounce the WS immediately).
  //
  // Both connect() implementations are idempotent (guarded against
  // double-connect), so re-running this effect on unrelated re-renders
  // is safe.
  useEffect(() => {
    if (!isAuthenticated || !user || !isSignalReady) {
      return;
    }
    const token = getAccessToken();
    if (!token) {
      return;
    }

    if (useWorker && workerRef.current) {
      // WorkerWebSocketClient.connect(url, token) — sends 'connect' command
      // to the SharedWorker which opens a single WS for the whole browser.
      workerRef.current.connect(wsUrl, token);
    } else if (!useWorker && wsRef.current) {
      // WebSocketConnection.connect(url?, token?) — updates config.url and
      // config.token if args are provided, then opens the socket.
      void wsRef.current.connect(wsUrl, token);
    }
    // No cleanup here — disconnect is handled by the dedicated effect below
    // so we don't tear down the connection on every dep change.
  }, [isAuthenticated, user, isSignalReady, wsUrl, useWorker]);

  // Шаг 5 — Disconnect on logout / unmount.
  useEffect(() => {
    if (!isAuthenticated) {
      // Direct mode: WebSocketConnection.disconnect() closes the socket,
      // stops heartbeat/reconnect, and removes all event listeners.
      // Worker mode: WorkerWebSocketClient.disconnect() sends 'disconnect'
      // to the worker (which closes the shared WS only if no other tabs
      // remain) and tears down this tab's MessagePort.
      if (useWorker && workerRef.current) {
        workerRef.current.disconnect();
      } else if (!useWorker && wsRef.current) {
        wsRef.current.disconnect();
      }
    }
  }, [isAuthenticated, useWorker]);

  useWorkerTokenPush(useWorker, workerRef);

  // Шаг 5 — Cleanup on full unmount of WebSocketProvider.
  //
  // Uses an empty dep array so the cleanup runs only when the provider is
  // actually unmounted (not on every dep change). We intentionally do NOT
  // call ws.disconnect() here for worker mode: another tab might still be
  // using the SharedWorker. The SharedWorker internally cleans itself up
  // when `tabs.size === 0`. For direct mode we DO tear down the WS since
  // it's tab-local.
  useEffect(() => {
    return () => {
      // Drain unsubscribe callbacks accumulated during the lifetime of
      // this provider (P2P sync, command bus, event subscriptions).
      // Intentional drain-at-unmount: the cleanup MUST read the LATEST ref
      // contents, not the (empty) snapshot captured when the effect ran.
      while (unsubsRef.current.length > 0) {
        // eslint-disable-next-line react-hooks/exhaustive-deps
        const unsub = unsubsRef.current.pop();
        try {
          unsub?.();
        } catch {
          /* ignore */
        }
      }
      if (!useWorker && wsRef.current) {
        try {
          wsRef.current.disconnect();
        } catch {
          /* ignore */
        }
      }
      // Worker mode: do NOT destroy the singleton SharedWorker — other
      // tabs may still be using it. WorkerWebSocketClient.disconnect()
      // would also tear down this tab's MessagePort, but React unmount
      // of the provider only happens on full app teardown, where leaving
      // a dangling MessagePort is harmless (the browser GC will close
      // it). Avoiding disconnect here prevents accidental closure of
      // the shared WS during HMR / StrictMode double-mount in dev.
    };
  }, [useWorker]);

   // Initialize P2P Sync Manager
   useEffect(() => {
     const deviceUuid = getDeviceUuid();
     if (user && deviceUuid && isSignalReady && !p2pSyncRef.current) {
       p2pSyncRef.current = initP2PSyncManager({
         user,
         deviceUuid,
         ws,
         getSignalDeviceId,
         setSyncStatus,
         unsubsRef,
       });
     }
   }, [user, getDeviceUuid, isSignalReady, ws, getSignalDeviceId]);

   // Initialize Command Bus
   useEffect(() => {
     if (!ws || !isSignalReady || !user || commandBusRef.current) {
       return;
     }
       const bus = createCommandBus(
         { maxRetries: 3, baseDelayMs: 1000 },
         {
           wsSend: (msg) => {
             void ws.sendMessage({
               type: msg.type,
               payload: msg.payload
             } as Parameters<typeof ws.sendMessage>[0]);
           },
           encrypt: async (recipientId, recipientDeviceId, message) => {
             const result = await signal.encrypt(recipientId, recipientDeviceId, message);
             return {
               body: uint8ArrayToBase64(result.body), // Convert Uint8Array to base64 string
               type: result.type
             };
           },
           decrypt: async (senderId, senderDeviceId, message, messageType) => {
             // message is Uint8Array (already converted from base64 by command-bus)
             return await signal.decrypt(senderId, senderDeviceId, message, messageType);
           },
           getCurrentUserId: () => user.id,
           getCurrentDeviceId: () => localStorage.getItem('device-id') || '',
           getSignalDeviceId: () => signal.getDeviceId(),
           // P2P encryption needs the RECIPIENT's devices — the bus cannot
           // derive them from our own session (see encryptCommandPayload).
           getRecipientDeviceIds: async (recipientId: string) =>
             (await chatService.getRecipientDevices(recipientId)).map(d => d.deviceId),
         }
       );
       
       commandBusRef.current = bus;
       setCommandBus(bus);

       // Subscribe to WebSocket command events
       const unsubAck = ws.on('command_ack', (data: unknown) => {
         bus.handleCommandAck(data as Record<string, unknown>);
       });
       const unsubEvent = ws.on('command_event', (data: unknown) => {
         void bus.handleCommandEvent(data as Record<string, unknown>);
       });
       const unsubError = ws.on('command_error', (data: unknown) => {
         bus.handleCommandError(data as Record<string, unknown>);
       });

       const unsubs = [unsubAck, unsubEvent, unsubError];
       unsubs.forEach(unsub => unsubsRef.current.push(unsub));

       // Global handler for device verification request
      const unsubVerification = bus.on(createDeviceVerificationHandler({ user, signal }));
      unsubsRef.current.push(unsubVerification);


      return () => {
        unsubVerification();
      };
      // One-shot singleton init: guarded by `!p2pSyncRef.current`; re-running on
      // `user` / `signal` / `isSignalReady` changes would unsubscribe the
      // device-verification handler (cleanup above) without re-subscribing it.
      // `ws.isConnected` is the deliberate re-trigger: P2P sync starts once the
      // socket is up.
      // eslint-disable-next-line react-hooks/exhaustive-deps
   }, [ws.isConnected, ws, queryClient]);

  // Send message
  const send = useCallback(async (type: string, payload: unknown): Promise<void> => {
    await ws.sendMessage({ type, payload } as Parameters<typeof ws.sendMessage>[0]);
  }, [ws]);

  // Subscribe to events
  const subscribe = useCallback((type: string, handler: MessageHandler): (() => void) => {
    const unsub = ws.on(type, handler);
    unsubsRef.current.push(unsub);
    return unsub;
  }, [ws]);

  // Typed event-subscription helpers (tracked in unsubsRef, drained at unmount)
  const subs = useMemo(() => createWsSubscriptionHelpers(ws, unsubsRef), [ws]);
  const {
    onMessage,
    onNewMessage,
    onMessageDelivered,
    onMessageRead,
    onUserOnline,
    onUserOffline,
    onSessionSync,
    onMessageRetry,
    onReadEvent,
    onReadAck,
    onPresence,
    onSyncRequest,
    onSyncHistory,
    onDeviceOnline,
    onSyncInvite,
    onSyncAccept,
    onSyncCancel,
    onSyncReject,
  } = subs;

  // Expose connect/disconnect so callers (e.g. UI buttons) can manage
  // the WebSocket lifecycle. The underlying WebSocketClient interface
  // may or may not implement these; fall back to no-op if absent.
  const connect = useCallback(async (): Promise<void> => {
    const lifecycle = ws as WebSocketClientInterface & {
      connect?: () => Promise<void>;
      disconnect?: () => void;
    };
    if (typeof lifecycle.connect === 'function') {
      return lifecycle.connect();
    }
  }, [ws]);

  const disconnect = useCallback((): void => {
    const lifecycle = ws as WebSocketClientInterface & {
      connect?: () => Promise<void>;
      disconnect?: () => void;
    };
    if (typeof lifecycle.disconnect === 'function') {
      lifecycle.disconnect();
    }
  }, [ws]);

  // P2P Sync: request history from another device
  const requestSync = useCallback(async () => {
    if (p2pSyncRef.current) {
      await p2pSyncRef.current.requestHistory();
    }
  }, []);

    // Context value (memoized)
    const value = useMemo<WebSocketContextType>(() => ({
      // Reactive mirrored state (see the subscribeToState effect above) —
      // re-renders consumers on every connect/disconnect/reconnect.
      isConnected: state.isConnected,
      isConnecting: state.isConnecting,
      reconnectAttempts: state.reconnectAttempts,
      lastError: state.lastError,
      connect,
      disconnect,
      send,
      subscribe,
      sendTyping: ws.sendTyping.bind(ws),
      sendMarkRead: ws.sendMarkRead.bind(ws),
      sendMultiDeviceMessage: ws.sendMultiDeviceMessage.bind(ws),
      sendGroupMessage: ws.sendGroupMessage.bind(ws),
      sendSessionSync: ws.sendSessionSync.bind(ws),
      sendMessageRetryRequest: ws.sendMessageRetryRequest.bind(ws),
      sendMessageAck: ws.sendMessageAck.bind(ws),
      onMessage,
      onNewMessage,
      onMessageDelivered,
      onMessageRead,
      onUserOnline,
      onUserOffline,
      onSessionSync,
      onMessageRetry,
      onReadEvent,
      onReadAck,
      onPresence,
      // P2P Sync
      p2pSyncManager: p2pSyncRef.current,
      syncStatus,
      requestSync,
      onSyncRequest,
      onSyncHistory,
      onDeviceOnline,
      // Two-phase sync events
      onSyncInvite,
      onSyncAccept,
      onSyncCancel,
      onSyncReject,
      // Command Bus
      commandBus,
    }), [
      state.isConnected,
      state.isConnecting,
      state.reconnectAttempts,
      state.lastError,
      connect,
      disconnect,
      send,
      subscribe,
      ws,
      onMessage,
      onNewMessage,
      onMessageDelivered,
      onMessageRead,
      onUserOnline,
      onUserOffline,
      onSessionSync,
      onMessageRetry,
      onReadEvent,
      onReadAck,
      onPresence,
      syncStatus,
      requestSync,
      onSyncRequest,
      onSyncHistory,
      onDeviceOnline,
      onSyncInvite,
      onSyncAccept,
      onSyncCancel,
      onSyncReject,
      commandBus,
    ]);

  return (
    <WebSocketContext.Provider value={value}>
      {children}
    </WebSocketContext.Provider>
  );
}

// ==================== Hook ====================

export function useWebSocketContext(): WebSocketContextType {
  const context = useContext(WebSocketContext);
  if (!context) {
    throw new Error('useWebSocketContext must be used within WebSocketProvider');
  }
  return context;
}

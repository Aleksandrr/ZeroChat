/**
 * Shared Worker WebSocket client base — worker lifecycle, state and the
 * refcounted worker-side subscription protocol. Decomposed from
 * worker-client.ts (RULES.md §1.11); the public WorkerWebSocketClient
 * subclass (worker-client.ts) adds convenience senders and typed event
 * handlers. Not part of the stable import surface.
 */

import type {
  ConnectionState,
  WorkerClientMessage,
  WorkerServerMessage,
} from '@/workers/websocket.worker';

import { type EventCallback,EventEmitter } from './event-emitter';
import { dispatchServerEvent, serverTypeForCanonical } from './event-normalizer';

/**
 * Default connection state
 */
const DEFAULT_STATE: ConnectionState = {
  isConnected: false,
  isConnecting: false,
  lastError: null,
  reconnectAttempts: 0,
  deviceId: null,
};

/**
 * Shared Worker WebSocket Client
 * 
 * Uses SharedWorker for a single WebSocket connection shared across all tabs.
 * Falls back to direct WebSocket if SharedWorker is not available.
 */
export abstract class WorkerWebSocketClientBase extends EventEmitter {
  protected worker: SharedWorker | null = null;
  protected port: MessagePort | null = null;
  protected tabId: string | null = null;
  protected state: ConnectionState = { ...DEFAULT_STATE };
  private stateListeners = new Set<(state: ConnectionState) => void>();
  protected destroyed = false;
  private activeSubscriptions = new Map<string, number>();
  // Store last connection params for reconnect
  private lastUrl: string | null = null;
  private lastToken: string | null = null;
  // Pending subscriptions to send when port becomes available
  private pendingSubscriptions = new Set<string>();

  constructor() {
    super();
  }
  // ==================== State Management ====================

  getState(): ConnectionState {
    return { ...this.state };
  }

  subscribeToState(listener: (state: ConnectionState) => void): () => void {
    this.stateListeners.add(listener);
    // Immediately call with current state
    listener(this.state);
    return () => this.stateListeners.delete(listener);
  }

  private updateState(updates: Partial<ConnectionState>): void {
    this.state = { ...this.state, ...updates };
    this.stateListeners.forEach((listener) => listener(this.state));
  }
  // ==================== Connection Management ====================

  /**
   * Connect to Shared Worker and establish WebSocket connection
   */
  connect(url: string, token: string): void {
    if (this.destroyed) {
      return;
    }

    // Store connection params for potential reconnect
    this.lastUrl = url;
    this.lastToken = token;

    // If worker exists but WebSocket is not connected, send connect command
    if (this.worker && this.port) {
      if (this.state.isConnected) {
        return;
      }
      // Worker exists but WebSocket not connected - send connect command
      this.sendToWorker({
        type: 'connect',
        payload: { token, url },
      });
      return;
    }

    // Check SharedWorker support
    if (typeof SharedWorker === 'undefined') {
      this.emit('error', new Error('SharedWorker not supported'));
      return;
    }

    try {
      // Create Shared Worker
      this.worker = new SharedWorker(
        new URL('@/workers/websocket.worker.ts', import.meta.url),
        { type: 'module', name: 'zerochat-ws' }
      );

      this.port = this.worker.port;
      this.port.start();

      // Track if we've received the initial connected message
      let receivedTabId = false;

      // Handle messages from worker
      this.port.onmessage = (event: MessageEvent) => {
        const message = event.data as WorkerServerMessage;
        
        // Handle initial tab ID assignment
        if (message.type === 'connected' && !receivedTabId) {
          receivedTabId = true;
          this.tabId = message.payload.tabId;

          // Send any pending subscriptions now that port is available
          this.sendPendingSubscriptions();

          // Now send connect command with stored params
          this.sendToWorker({
            type: 'connect',
            payload: { token: this.lastToken!, url: this.lastUrl! },
          });
          return;
        }
        
        this.handleWorkerMessage(message);
      };

      this.port.onmessageerror = (event: MessageEvent) => {
        console.error('[WorkerClient] Message error:', event);
        this.emit('error', new Error('Worker message error'));
      };

    } catch (error) {
      console.error('[WorkerClient] Failed to create worker:', error);
      this.emit('error', error);
    }
  }

  /**
   * Disconnect from Shared Worker
   */
  disconnect(): void {
    if (!this.worker) return;

    this.sendToWorker({ type: 'disconnect' });

    this.port?.close();
    this.worker = null;
    this.port = null;
    this.tabId = null;
    this.lastUrl = null;
    this.lastToken = null;
    this.updateState({ ...DEFAULT_STATE });
  }

  /**
   * Шаг 5 lifecycle: push a fresh token to the worker without doing a full
   * reconnect. Called by WebSocketContext when TokenRefreshManager reports
   * a new JWT. The worker will use this token on its next reconnect attempt.
   * If the WS is currently dead, the worker will reconnect immediately.
   *
   * If the port is not yet available (no prior connect() succeeded), this
   * is a no-op: the caller is expected to invoke connect() with the fresh
   * token once auth+signal are ready.
   */
  updateToken(token: string): void {
    if (!this.port) {
      // No active worker connection — nothing to push to. The next
      // connect(url, token) call carries the fresh token explicitly.
      return;
    }
    this.sendToWorker({ type: 'update-token', payload: { token } });
  }

  /**
   * Destroy the client completely
   */
  destroy(): void {
    this.destroyed = true;
    this.disconnect();
    this.removeAllListeners();
    this.stateListeners.clear();
  }
    // ==================== Messaging ====================

   /**
    * Send a message through WebSocket
    */
   send(type: string, data: unknown): void {
    if (!this.port) {
      console.error('[WorkerClient] Not connected to worker');
      return;
    }

    this.sendToWorker({
      type: 'send',
      payload: { type, data },
    });
  }

   /**
    * Subscribe to specific event types from WebSocket
    * DEPRECATED: Use subscribeToEvent(type, handler) instead
    */
   subscribe(eventTypes: string[]): () => void {
     if (!this.port) {
       console.error('[WorkerClient] Not connected to worker');
       return () => undefined;
     }

     this.sendToWorker({
       type: 'subscribe',
       // Translate canonical names (e.g. SESSION_SYNC) to the server WS types
       // the worker routes by (e.g. session_sync)
       payload: { eventTypes: eventTypes.map(serverTypeForCanonical) },
     });

     return () => {
       this.sendToWorker({
         type: 'unsubscribe',
         payload: { eventTypes: eventTypes.map(serverTypeForCanonical) },
       });
     };
   }

   /**
    * Subscribe to a specific event type with handler
    * Implements WebSocketClientInterface.subscribe
    */
   subscribeToEvent(type: string, handler: EventCallback): () => void {
     // Register local handler via EventEmitter
     this.on(type, handler);

     // Subscribe to the SERVER-side event type in the worker (canonical name
     // translation — the worker routes by server WS types)
     const serverType = serverTypeForCanonical(type);
     if (this.port) {
       this.sendToWorker({
         type: 'subscribe',
         payload: { eventTypes: [serverType] },
       });
     }

     // Return unsubscribe function
     return () => {
       this.off(type, handler);
       if (this.port) {
         this.sendToWorker({
           type: 'unsubscribe',
           payload: { eventTypes: [serverType] },
         });
       }
     };
   }

  /**
   * Set device ID for this connection
   */
  setDeviceId(deviceId: string): void {
    this.sendToWorker({
      type: 'set-device-id',
      payload: { deviceId },
    });
  }
  onStatus(callback: (state: ConnectionState) => void): () => void {
    return this.subscribeToState(callback);
  }

  /**
   * Subscribe to messages
   */
  onMessage(callback: (data: unknown) => void): () => void {
    return this.on('message', callback as EventCallback);
  }

  /**
   * Subscribe to errors
   */
  onError(callback: (error: Error) => void): () => void {
    return this.on('error', callback as EventCallback);
  }

  /**
   * Subscribe to disconnect events
   */
  onDisconnected(callback: (reason?: string) => void): () => void {
    return this.on('disconnected', callback as EventCallback);
  }

  /**
   * Subscribe to reconnecting events
   */
  onReconnecting(callback: (attempt: number, delay: number) => void): () => void {
    return this.on('reconnecting', callback as EventCallback);
  }
  // ==================== WebSocketConnection-compatible Event Handlers ====================

  /**
   * Generic event subscription (compatible with WebSocketConnection)
   * Automatically subscribes to events in SharedWorker
   */
  on<T = unknown>(event: string, callback: (data: T) => void): () => void {
    // The SharedWorker routes incoming server messages by comparing the
    // subscribed name with the SERVER WS type. Canonical names (SESSION_SYNC,
    // MESSAGE_DELIVERED, …) must therefore be translated before subscribing,
    // while the LOCAL emitter stays keyed by the canonical name the consumer
    // used (dispatchServerEvent performs the fan-out on arrival).
    const serverType = serverTypeForCanonical(event);
    const count = this.activeSubscriptions.get(serverType) || 0;
    if (count === 0) {
      if (this.port) {
        this.sendToWorker({
          type: 'subscribe',
          payload: { eventTypes: [serverType] },
        });
      } else {
        // Queue subscription for when port becomes available
        this.pendingSubscriptions.add(serverType);
      }
    }
    this.activeSubscriptions.set(serverType, count + 1);

    // Add local listener
    const unsub = super.on(event, callback as EventCallback);

    // Return wrapped unsubscribe that also updates SharedWorker
    return () => {
      unsub();
      const newCount = (this.activeSubscriptions.get(serverType) || 1) - 1;
      if (newCount === 0) {
        this.activeSubscriptions.delete(serverType);
        this.pendingSubscriptions.delete(serverType);
        if (this.port) {
          this.sendToWorker({
            type: 'unsubscribe',
            payload: { eventTypes: [serverType] },
          });
        }
      } else {
        this.activeSubscriptions.set(serverType, newCount);
      }
    };
  }

  /**
   * Send all pending subscriptions to the worker
   */
  private sendPendingSubscriptions(): void {
    if (this.pendingSubscriptions.size === 0 || !this.port) return;
    
    const eventTypes = Array.from(this.pendingSubscriptions);
    
    this.sendToWorker({
      type: 'subscribe',
      payload: { eventTypes },
    });
    
    this.pendingSubscriptions.clear();
  }
  // ==================== Internal Methods ====================

  private sendToWorker(message: WorkerClientMessage): void {
    if (this.port) {
      this.port.postMessage(message);
    }
  }

  private handleWorkerMessage(message: WorkerServerMessage): void {
    switch (message.type) {
      case 'connected':
        this.tabId = message.payload.tabId;
        this.emit('connected', {});
        break;

      case 'state':
        this.updateState(message.payload);
        break;

      case 'message': {
        const serverMessage = message.payload as unknown as { type: string; payload?: unknown; timestamp?: number };
        // Canonical event dispatch — identical event names AND payload shapes
        // as direct mode (see lib/websocket/event-normalizer.ts).
        dispatchServerEvent(serverMessage, (eventName, eventData) => {
          this.emit(eventName, eventData);
        });
        break;
      }

      case 'disconnected':
        this.emit('disconnected', message.payload.reason);
        break;

      case 'error':
        this.emit('error', new Error(message.payload.message));
        break;

      case 'reconnecting':
        this.emit('reconnecting', message.payload.attempt, message.payload.delay);
        break;
    }
  }
  // ==================== Getters ====================

  getTabId(): string | null {
    return this.tabId;
  }

  get isConnected(): boolean {
    return this.state.isConnected;
  }

  get isConnecting(): boolean {
    return this.state.isConnecting;
  }
}

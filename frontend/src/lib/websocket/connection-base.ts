/**
 * WebSocket Connection base — socket lifecycle, state and heartbeat/reconnect
 * wiring. Decomposed from connection.ts (RULES.md §1.11); the public
 * WebSocketConnection subclass (connection.ts) adds the typed subscription
 * surface. Not part of the stable import surface — import from
 * `@/lib/websocket/connection` instead.
 */

import { type EventCallback,EventEmitter } from './event-emitter';
import { dispatchServerEvent } from './event-normalizer';
import { HeartbeatManager } from './heartbeat';
import { MessageSender } from './message-sender';
import { type ReconnectConfig,ReconnectManager } from './reconnect';
import {
  type ConnectionState,
  DEFAULT_WS_CONFIG,
  type WSConfig} from './types';

/**
 * WebSocket Connection Manager Class
 */
export abstract class WebSocketConnectionBase {
  protected ws: WebSocket | null = null;
  protected config: WSConfig;
  protected state: ConnectionState;
  protected eventEmitter: EventEmitter;
  protected reconnectManager: ReconnectManager;
  protected messageSender: MessageSender;
  private heartbeatManager: HeartbeatManager;
  private explicitDisconnect = false;
  private stateListeners = new Set<(state: ConnectionState) => void>();
  /** RC-5 fix: Flag to prevent ReconnectManager from connecting during explicit connect() */
  private isExplicitConnecting = false;
  constructor(config: Partial<WSConfig> = {}) {
    this.config = { ...DEFAULT_WS_CONFIG, ...config };
    this.state = {
      isConnected: false,
      isConnecting: false,
      lastError: null,
      reconnectAttempts: 0,
    };
    this.eventEmitter = new EventEmitter();
    
    const reconnectConfig: Partial<ReconnectConfig> = {
      autoReconnect: this.config.autoReconnect,
      maxReconnectAttempts: this.config.maxReconnectAttempts,
      baseInterval: this.config.reconnectInterval,
    };
    this.reconnectManager = new ReconnectManager(reconnectConfig);
    // RC-3 fix: Use getToken callback if provided, with token refresh support
    // RC-5 fix: Check isExplicitConnecting to avoid conflict with explicit connect()
    this.reconnectManager.setReconnectCallback(async () => {
      // RC-5: Skip if explicit connection is in progress
      if (this.isExplicitConnecting) {
        return;
      }
      
      let freshToken: string;
      if (this.config.getToken) {
        // Use the provided callback which handles token refresh
        freshToken = await this.config.getToken();
      } else {
        // Fallback to direct localStorage access (may fail with expired token)
        freshToken = localStorage.getItem('access-token') || '';
      }
      await this.connect(this.config.url, freshToken);
    });

    this.messageSender = new MessageSender(
      this.eventEmitter,
      () => this.ws,
      () => this.state.isConnected
    );

    this.heartbeatManager = new HeartbeatManager(
      () => this.sendPing(),
      { interval: this.config.heartbeatInterval }
    );
  }
  // ==================== State Management ====================

  getState(): ConnectionState {
    return { ...this.state };
  }

  subscribeToState(listener: (state: ConnectionState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  protected updateState(updates: Partial<ConnectionState>): void {
    this.state = { ...this.state, ...updates };
    this.stateListeners.forEach(listener => listener(this.state));
  }

  // Getters for synchronous state access (RC-9 fix: avoid React state desync)
  get isConnected(): boolean {
    return this.state.isConnected;
  }

  get isConnecting(): boolean {
    return this.state.isConnecting;
  }

  // ==================== Connection Management ====================
  
  /** RC-7 fix: AbortController for cancelling connect() on disconnect() */
  private connectAbortController: AbortController | null = null;
  /** RC-7 fix: Timeout ID for cleanup */
  private connectTimeoutId: ReturnType<typeof setTimeout> | null = null;
  /** Pending resolve function for connect promise - called when handshake_ack received */
  private pendingConnectResolve: (() => void) | null = null;
  async connect(url?: string, token?: string): Promise<void> {
    // RC-5 fix: Block if explicit connection is already in progress
    if (this.isExplicitConnecting) {
      return;
    }

    // RC-6 fix: Also skip if already connected
    if (this.state.isConnected) {
      return;
    }
    
    this.isExplicitConnecting = true;
    
    // RC-7 fix: Create AbortController for this connection attempt
    this.connectAbortController = new AbortController();
    const { signal } = this.connectAbortController;
    
    if (url) this.config.url = url;
    if (token) this.config.token = token;

    // RC-6 fix: Close existing socket BEFORE creating new one
    if (this.ws) {
      const oldWs = this.ws;
      this.ws = null; // Clear reference first
      if (oldWs.readyState === WebSocket.OPEN || oldWs.readyState === WebSocket.CONNECTING) {
        oldWs.close(1000, 'Reconnecting');
      }
    }

    this.updateState({ isConnecting: true, lastError: null });
    this.reconnectManager.stop(); // Stop any pending reconnect attempts

    const authToken = this.config.token || localStorage.getItem('access-token') || '';

    const wsUrl = authToken ? `${this.config.url}?token=${authToken}` : this.config.url;

    return new Promise((resolve, reject) => {
      // Store resolve function to call after handshake_ack
      this.pendingConnectResolve = resolve;
      
      // RC-7 fix: Check if already aborted before creating socket
      if (signal.aborted) {
        this.isExplicitConnecting = false;
        this.pendingConnectResolve = null;
        reject(new Error('Connection aborted'));
        return;
      }
      
      try {
        this.ws = new WebSocket(wsUrl);

        // RC-7 fix: Store reference to this socket for abort cleanup
        const currentWs = this.ws;

        this.ws.onopen = () => {
          // RC-7 fix: Check if aborted during connection
          if (signal.aborted) {
            currentWs.close(1000, 'Aborted');
            return;
          }
          
          // RC-7 fix: Clear timeout on successful connection
          if (this.connectTimeoutId) {
            clearTimeout(this.connectTimeoutId);
            this.connectTimeoutId = null;
          }
          
          if (authToken) {
            // FIX: Wait for readyState to be OPEN
            const sendHandshake = () => {
              if (signal.aborted) {
                return;
              }
              if (this.ws?.readyState === WebSocket.OPEN) {
                this.ws.send(JSON.stringify({
                  type: 'handshake',
                  payload: { token: authToken },
                  timestamp: Date.now(),
                  messageId: this.messageSender.generateMessageId(),
                }));
                // Don't resolve here - wait for handshake_ack from server
              } else {
                // Retry after a short delay
                setTimeout(sendHandshake, 10);
              }
            };
            sendHandshake();
          } else {
            this.handleOpen();
            this.isExplicitConnecting = false;
            resolve();
          }
          
          // RC-7 fix: Reset flag ONLY after successful connection (handshake_ack received)
          // Note: resolve() is now called in handleOpen() after handshake_ack
        };

        this.ws.onmessage = (event) => this.handleMessage(event);
        this.ws.onclose = (event) => this.handleClose(event);
        this.ws.onerror = () => {
          // RC-7 fix: Reset flag on error
          this.isExplicitConnecting = false;
          this.pendingConnectResolve = null;
          this.handleError();
        };

        // RC-7 fix: Listen for abort signal
        signal.addEventListener('abort', () => {
          if (currentWs.readyState === WebSocket.CONNECTING || currentWs.readyState === WebSocket.OPEN) {
            currentWs.close(1000, 'Aborted');
          }
          if (this.connectTimeoutId) {
            clearTimeout(this.connectTimeoutId);
            this.connectTimeoutId = null;
          }
          this.isExplicitConnecting = false;
          reject(new Error('Connection aborted'));
        });

        // RC-7 fix: Store timeout ID for cleanup
        this.connectTimeoutId = setTimeout(() => {
          if (this.ws?.readyState !== WebSocket.OPEN) {
            this.isExplicitConnecting = false;
            reject(new Error('WebSocket connection timeout'));
          }
        }, 10000);
        
      } catch (error) {
        console.error('[WebSocket] Error creating socket:', error);
        this.isExplicitConnecting = false;
        reject(error);
      }
    });
  }

  disconnect(): void {
    // RC-7 fix: Abort any pending connection attempt
    if (this.connectAbortController) {
      this.connectAbortController.abort();
      this.connectAbortController = null;
    }
    
    // RC-7 fix: Clear any pending timeout
    if (this.connectTimeoutId) {
      clearTimeout(this.connectTimeoutId);
      this.connectTimeoutId = null;
    }
    
    this.explicitDisconnect = true;
    this.reconnectManager.stop();
    this.heartbeatManager.stop();

    if (this.ws) {
      this.ws.close(1000, 'Client disconnect');
      this.ws = null;
    }

    this.updateState({
      isConnected: false,
      isConnecting: false,
      reconnectAttempts: 0,
    });

    this.eventEmitter.removeAllListeners();
  }

  async reconnect(): Promise<void> {
    this.disconnect();
    const freshToken = localStorage.getItem('access-token') || '';
    await new Promise(resolve => setTimeout(resolve, 100));
    await this.connect(this.config.url, freshToken);
  }

  // ==================== Internal Handlers ====================

  private handleOpen(): void {
    this.updateState({
      isConnected: true,
      isConnecting: false,
      lastError: null,
      reconnectAttempts: 0,
    });

    this.reconnectManager.reset();
    this.heartbeatManager.start();
    this.eventEmitter.emit('connected', {});
    this.messageSender.resendPendingMessages();
    
    // Resolve the connect promise after handshake is acknowledged
    // This ensures isConnected is true before any code tries to send messages
    if (this.pendingConnectResolve) {
      this.pendingConnectResolve();
      this.pendingConnectResolve = null;
    }
    
    // Also reset isExplicitConnecting flag
    if (this.isExplicitConnecting) {
      this.isExplicitConnecting = false;
    }
  }

  private handleMessage(event: MessageEvent): void {
    try {
      const data = JSON.parse(event.data);

      // Transport-level control messages (handled before canonical dispatch)
      if (data.type === 'ack' && data.messageId) {
        this.messageSender.removePendingMessage(data.messageId);
        this.eventEmitter.emit('acked', data.messageId);
      }

      if (data.type === 'pong') {
        this.eventEmitter.emit('pong', data);
        return;
      }

      if (data.type === 'error') {
        if (data.payload?.code === 'SIGNAL_DEVICE_NOT_READY') {
          console.warn('[WebSocket] SIGNAL_DEVICE_NOT_READY error received');
          const error = new Error('SIGNAL_DEVICE_NOT_READY');
          (error as Error & { code?: string }).code = 'SIGNAL_DEVICE_NOT_READY';
          this.updateState({ lastError: error, isConnecting: false });
          this.eventEmitter.emit('signal_not_ready', error);
          return;
        }
        // Other server errors: emit an Error instance (parity with worker mode)
        this.eventEmitter.emit(
          'error',
          new Error((data.payload as { message?: string } | undefined)?.message || 'Server error'),
        );
        return;
      }

      if (data.type === 'handshake_ack' && data.success) {
        this.handleOpen();
        return;
      }

      // Canonical event dispatch — identical naming/shapes as SharedWorker mode
      // (see lib/websocket/event-normalizer.ts for the shape contract).
      dispatchServerEvent(data, (eventName, eventData) => {
        this.eventEmitter.emit(eventName, eventData);
      });
    } catch (error) {
      console.error('[WebSocket] Failed to parse message:', error);
    }
  }

  private handleClose(event: CloseEvent): void {
    this.heartbeatManager.stop();
    
    // Capture explicitDisconnect BEFORE resetting it
    const wasExplicitDisconnect = this.explicitDisconnect;
    this.explicitDisconnect = false;

    this.updateState({
      isConnected: false,
      isConnecting: false,
    });

    this.eventEmitter.emit('disconnected', { code: event.code, reason: event.reason });

    if (event.code === 4003 || event.reason?.includes('SIGNAL_DEVICE_NOT_READY')) {
      console.warn('[WebSocket] Closed due to SIGNAL_DEVICE_NOT_READY');
      const error = new Error('SIGNAL_DEVICE_NOT_READY');
      (error as Error & { code?: string }).code = 'SIGNAL_DEVICE_NOT_READY';
      this.updateState({ lastError: error });
      this.eventEmitter.emit('signal_not_ready', error);
      return;
    }

    // Check explicit disconnect FIRST (before other conditions)
    if (wasExplicitDisconnect) {
      return;
    }

    // RC-6 fix: Don't reconnect if explicit connection is in progress
    if (this.isExplicitConnecting) {
      return;
    }

    if (this.state.isConnecting) {
      return;
    }

    if (event.code === 1000) {
      return;
    }

    if (this.reconnectManager.canReconnect()) {
      this.updateState({ reconnectAttempts: this.reconnectManager.getAttempts() + 1 });
      this.reconnectManager.scheduleReconnect();
    }
  }

  private handleError(): void {
    const error = new Error('WebSocket error');
    this.updateState({ lastError: error });
    this.eventEmitter.emit('error', error);
  }

  private sendPing(): void {
    if (this.state.isConnected && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ 
        type: 'ping', 
        timestamp: Date.now(),
        id: `ping-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`
      }));
    }
  }
  // ==================== Event Subscriptions ====================

  on<T = unknown>(event: string, callback: (data: T) => void): () => void {
    return this.eventEmitter.on(event, callback as EventCallback);
  }
  // ==================== Pending Messages ====================

  getPendingMessages = () => this.messageSender.getPendingMessages();
  clearPendingMessages = () => this.messageSender.clearPendingMessages();
}
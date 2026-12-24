/**
 * Shared Worker WebSocket Client — public facade.
 *
 * Decomposed (RULES.md §1.11): worker lifecycle/state live in
 * worker-client-base.ts; this module keeps the stable import surface —
 * the WorkerWebSocketClient class with convenience senders
 * (sendTyping, sendGroupMessage, ...) and typed event handlers
 * (onNewMessage, onSyncInvite, ...).
 */

import type { WSAttachment } from '@/types/websocket';
import type {
  ConnectionState,
  WorkerClientMessage,
  WorkerServerMessage,
} from '@/workers/websocket.worker';

import { WorkerWebSocketClientBase } from './worker-client-base';

export type { ConnectionState, WorkerClientMessage, WorkerServerMessage };

/**
 * Shared Worker WebSocket Client
 *
 * Uses SharedWorker for a single WebSocket connection shared across all tabs.
 * Falls back to direct WebSocket if SharedWorker is not available.
 */
export class WorkerWebSocketClient extends WorkerWebSocketClientBase {
  // ==================== Convenience Methods ====================

  /**
   * Send a message (compatible with WebSocketConnection.sendMessage)
   */
  sendMessage(m: { type: string; payload: unknown }): Promise<void> {
    this.send(m.type, m.payload);
    return Promise.resolve();
  }

  /**
   * Send typing indicator
   */
  sendTyping(chatId: string, isTyping: boolean): void {
    this.send('typing', { chatId, isTyping });
  }

  /**
   * Send mark read
   */
  sendMarkRead(chatId: string, messageIds?: string[]): void {
    this.send('mark_read', { chatId, messageIds });
  }

  /**
   * Send presence status
   */
  sendPresence(status: 'online' | 'offline'): void {
    this.send('presence', { status });
  }

   /**
    * Send multi-device message
    */
    sendMultiDeviceMessage(
      chatId: string,
      recipientId: string,
      recipientMessages: { deviceId: number; content: string; messageType: number }[],
      senderMessages?: { deviceId: number; content: string; messageType: number }[],
      attachments?: WSAttachment[],
      replyTo?: string,
      metadata?: Record<string, unknown>
    ): Promise<string> {
     const messageId = `msg-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
     this.send('multi_message', {
       chatId,
       recipientId,
       recipientMessages,
       senderMessages,
       attachments,
       replyTo,
       metadata,
       messageId,
     });
     return Promise.resolve(messageId);
   }

  /**
   * Send group message (Sender Key)
   */
   sendGroupMessage(
     chatId: string,
     senderUserId: string,
     senderDeviceId: string,
     content: string,
     messageId?: string,
     senderKeyId?: string,
     replyTo?: string,
     attachments?: WSAttachment[],
     senderKeyDistribution?: string,
     metadata?: Record<string, unknown>
   ): Promise<string> {
    const msgId = messageId || `msg-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    this.send('group_message', {
      chatId,
      senderUserId,
      senderDeviceId,
      content,
      messageId: msgId,
      senderKeyId,
      replyTo,
      attachments,
      senderKeyDistribution,
      metadata,
    });
    return Promise.resolve(msgId);
  }

  /**
   * Send session sync request
   */
  sendSessionSync(
    userId: string,
    deviceId: number,
    reason: 'session_refresh' | 'new_device' | 'retry_request'
  ): void {
    this.send('session_sync', { userId, deviceId, reason });
  }

  /**
   * Send message retry request
   */
  sendMessageRetryRequest(
    originalMessageId: string,
    chatId: string,
    senderId: string,
    senderDeviceId: number
  ): void {
    this.send('message_retry', {
      originalMessageId,
      chatId,
      senderId,
      senderDeviceId,
    });
  }

  /**
   * Send `message_ack` for a pending/offline message.
   *
   * Server deletes the pending message from the DB only after this ACK
   * is received. Without it, `resetStaleDelivering` will re-deliver the
   * same pending message after ACK_TIMEOUT_MS, producing duplicates.
   *
   * Should be sent AFTER the client has successfully decrypted the
   * message and persisted it to IndexedDB.
   */
  sendMessageAck(messageId: string): void {
    this.send('message_ack', { messageId });
  }

  // ==================== Event Handlers ====================

  /**
   * Subscribe to connection state changes
   */
  /**
   * Subscribe to NEW_MESSAGE events
   */
  onNewMessage(callback: (data: unknown) => void): () => void {
    return this.on('NEW_MESSAGE', callback);
  }

  /**
   * Subscribe to MESSAGE_DELIVERED events
   */
  onMessageDelivered(callback: (data: unknown) => void): () => void {
    return this.on('MESSAGE_DELIVERED', callback);
  }

  /**
   * Subscribe to MESSAGE_READ events
   */
  onMessageRead(callback: (data: unknown) => void): () => void {
    return this.on('MESSAGE_READ', callback);
  }

  /**
   * Subscribe to USER_ONLINE events
   */
  onUserOnline(callback: (data: { userId: string }) => void): () => void {
    return this.on('USER_ONLINE', (data: { type: string; payload: { userId: string } }) => {
      callback(data.payload);
    });
  }

  /**
   * Subscribe to USER_OFFLINE events
   */
  onUserOffline(callback: (data: { userId: string }) => void): () => void {
    return this.on('USER_OFFLINE', (data: { type: string; payload: { userId: string } }) => {
      callback(data.payload);
    });
  }

  /**
   * Subscribe to SESSION_SYNC events
   */
  onSessionSync(callback: (data: { userId: string; deviceId: number; reason: string }) => void): () => void {
    return this.on('SESSION_SYNC', (data: { type: string; payload: { userId: string; deviceId: number; reason: string } }) => {
      callback(data.payload);
    });
  }

  /**
   * Subscribe to MESSAGE_RETRY events
   */
  onMessageRetry(callback: (data: { originalMessageId: string; chatId: string; senderId: string; senderDeviceId: number }) => void): () => void {
    return this.on('MESSAGE_RETRY', (data: { type: string; payload: { originalMessageId: string; chatId: string; senderId: string; senderDeviceId: number } }) => {
      callback(data.payload);
    });
  }

  /**
   * Subscribe to read events
   */
  onReadEvent(callback: (data: unknown) => void): () => void {
    return this.on('read', callback);
  }

  /**
   * Subscribe to read_ack events
   */
  onReadAck(callback: (data: unknown) => void): () => void {
    return this.on('read_ack', callback);
  }

  /**
   * Subscribe to presence events
   */
  onPresence(callback: (data: { userId: string; status: 'online' | 'offline'; lastSeen?: string }) => void): () => void {
    return this.on('presence', callback);
  }

  /**
   * Subscribe to typing events
   */
  onTyping(callback: (data: { userId: string; chatId: string }) => void): () => void {
    return this.on('typing', callback);
  }

  /**
   * Subscribe to sync_request events
   */
  onSyncRequest(callback: (data: { requestingDeviceId: string; requestingSignalDeviceId?: number; targetDeviceId?: string; vectorClock: Record<string, number> }) => void): () => void {
    return this.on('sync_request', callback);
  }

  /**
   * Subscribe to sync_history events
   */
  onSyncHistory(callback: (data: { targetDeviceId: string; senderDeviceId: string; senderSignalDeviceId?: number; encryptedHistory: string; vectorClock: Record<string, number> }) => void): () => void {
    return this.on('sync_history', callback);
  }

  /**
   * Subscribe to sync_ack events
   */
  onSyncAck(callback: (data: { deviceId: string; newVectorClock: Record<string, number> }) => void): () => void {
    return this.on('sync_ack', callback);
  }

  /**
   * Subscribe to device_online events
   */
  onDeviceOnline(callback: (data: { userId: string; deviceId: string; signalDeviceId: number; deviceName?: string }) => void): () => void {
    return this.on('device_online', callback);
  }

  // ==================== Two-Phase Sync Event Handlers ====================

  /**
   * Subscribe to sync_invite events
   */
  onSyncInvite(callback: (data: { invitingDeviceId: string; invitingDeviceName?: string; timestamp: number }) => void): () => void {
    return this.on('sync_invite', callback);
  }

  /**
   * Subscribe to sync_accept events
   */
  onSyncAccept(callback: (data: { acceptingDeviceId: string; targetDeviceId: string; timestamp: number }) => void): () => void {
    return this.on('sync_accept', callback);
  }

  /**
   * Subscribe to sync_cancel events
   */
  onSyncCancel(callback: (data: { invitingDeviceId: string; acceptedByDeviceId: string; reason?: string }) => void): () => void {
    return this.on('sync_cancel', callback);
  }

  /**
   * Subscribe to sync_reject events
   */
  onSyncReject(callback: (data: { rejectingDeviceId: string; targetDeviceId: string; timestamp: number }) => void): () => void {
    return this.on('sync_reject', callback);
  }

  /**
   * Subscribe to signal_not_ready events
   */
  onSignalNotReady(callback: (error: Error) => void): () => void {
    return this.on('signal_not_ready', callback);
  }

  /**
   * Subscribe to connected events
   */
  onConnected(callback: () => void): () => void {
    return this.on('connected', callback);
  }

}

/**
 * Create a Shared Worker WebSocket client
 */
export function createWorkerClient(): WorkerWebSocketClient {
  return new WorkerWebSocketClient();
}

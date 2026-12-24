/**
 * WebSocket Connection Manager — public facade.
 *
 * Decomposed (RULES.md §1.11): lifecycle/state/heartbeat live in
 * connection-base.ts (WebSocketConnectionBase); this module keeps the
 * stable import surface — the WebSocketConnection class with the send
 * delegations and the typed subscription API (onMessage, onGroupMessage,
 * onSyncInvite, ...).
 */

import type { WSAttachment, WSMessage } from '@/types/websocket';

import { WebSocketConnectionBase } from './connection-base';
import {
  type ConnectionState,
  DEFAULT_WS_CONFIG,
  type PendingMessage,
  type WSConfig,
} from './types';

// Re-export types for backward compatibility
export type { ConnectionState, PendingMessage,WSConfig };
export { DEFAULT_WS_CONFIG };

/**
 * WebSocket Connection Manager Class
 */
export class WebSocketConnection extends WebSocketConnectionBase {
  // ==================== Message Sending ====================

  sendMessage = (m: Omit<WSMessage, 'messageId' | 'timestamp'>) => this.messageSender.sendMessage(m);
  
  /**
   * Send a message with type and data (compatible with WebSocketClientInterface)
   */
  send = (type: string, data: unknown): void => {
    void this.messageSender.sendMessage({ type, payload: data } as Omit<WSMessage, 'messageId' | 'timestamp'>);
  };
  
    sendMultiDeviceMessage = (
      chatId: string,
      recipientId: string,
      recipientMessages: { deviceId: number; content: string; messageType: number }[],
      senderMessages?: { deviceId: number; content: string; messageType: number }[],
      attachments?: WSAttachment[],
      replyTo?: string,
      metadata?: Record<string, unknown>
    ) => this.messageSender.sendMultiDeviceMessage(chatId, recipientId, recipientMessages, senderMessages, attachments, replyTo, metadata);
  sendHandshake = (t: string) => this.messageSender.sendHandshake(t);
  sendAck = (id: string) => this.messageSender.sendAck(id);
  sendTyping = (c: string, i: boolean) => this.messageSender.sendTyping(c, i);
  sendPresence = (s: 'online' | 'offline') => this.messageSender.sendPresence(s);
  sendSessionSync = (u: string, d: number, r: 'session_refresh' | 'new_device' | 'retry_request') => 
    this.messageSender.sendSessionSync(u, d, r);
  sendMessageRetryRequest = (o: string, c: string, s: string, d: number) => 
    this.messageSender.sendMessageRetryRequest(o, c, s, d);
  sendMarkRead = (c: string, m?: string[]) => this.messageSender.sendMarkRead(c, m);
  /**
   * Send `message_ack` for a pending message — confirms receipt + decryption.
   * Server deletes the pending row from DB only after this ACK.
   */
  sendMessageAck = (m: string) => this.messageSender.sendMessageAck(m);

  // ==================== Group Message Sending ====================

  /**
   * Send encrypted group message (Sender Key)
   */
  sendGroupMessage = (
    chatId: string,
    senderUserId: string,
    senderDeviceId: string,
    content: string,
    messageId: string,
    senderKeyId?: string,
    replyTo?: string,
    attachments?: WSAttachment[],
    senderKeyDistribution?: string,
    metadata?: Record<string, unknown>
  ) => this.messageSender.sendGroupMessage(chatId, senderUserId, senderDeviceId, content, messageId, senderKeyId, replyTo, attachments, senderKeyDistribution, metadata);

  /**
   * Request Sender Key update for a group
   */
  sendGroupKeyUpdate = (
    chatId: string,
    requestingUserId: string,
    requestingDeviceId: string,
    reason: 'member_joined' | 'member_left' | 'admin_changed' | 'manual_request'
  ) => this.messageSender.sendGroupKeyUpdate(chatId, requestingUserId, requestingDeviceId, reason);

  /**
   * Sync Sender Keys between user's own devices
   */
  sendGroupSync = (
    chatId: string,
    senderUserId: string,
    senderKeyId: string,
    senderKey: string,
    senderKeySignature?: string
  ) => this.messageSender.sendGroupSync(chatId, senderUserId, senderKeyId, senderKey, senderKeySignature);

  onMessage = (cb: (data: WSMessage) => void) => this.on('message', cb);
  onAck = (cb: (id: string) => void) => this.on('acked', cb);
  onTyping = (cb: (d: { userId: string; chatId: string }) => void) =>
    // 'typing' arrives as the UNWRAPPED payload (canonical dispatch — parity
    // with worker mode, which never wrapped it)
    this.on('typing', cb);
  onPresence = (cb: (d: { userId: string; status: 'online' | 'offline'; lastSeen?: string }) => void) =>
    this.on('presence', (data: { userId: string; status: 'online' | 'offline'; lastSeen?: string }) => {
      cb(data);
    });
  onConnected = (cb: () => void) => this.on('connected', cb);
  onDisconnected = (cb: (d: { code: number; reason: string }) => void) => this.on('disconnected', cb);
  onError = (cb: (e: Error) => void) => this.on('error', cb);
  onSignalNotReady = (cb: (e: Error) => void) => this.on('signal_not_ready', cb);
  onNewMessage = (cb: (d: unknown) => void) => this.on('NEW_MESSAGE', cb);
  onMessageDelivered = (cb: (d: unknown) => void) => this.on('MESSAGE_DELIVERED', cb);
  onMessageRead = (cb: (d: unknown) => void) => this.on('MESSAGE_READ', cb);
  onUserOnline = (cb: (d: { userId: string }) => void) =>
    this.on('USER_ONLINE', (data: { type: string; payload: { userId: string } }) => {
      cb(data.payload);
    });
  onUserOffline = (cb: (d: { userId: string }) => void) =>
    this.on('USER_OFFLINE', (data: { type: string; payload: { userId: string } }) => {
      cb(data.payload);
    });
  onSessionSync = (cb: (d: { userId: string; deviceId: number; reason: string }) => void) =>
    this.on('SESSION_SYNC', (data: { type: string; payload: { userId: string; deviceId: number; reason: string } }) => {
      cb(data.payload);
    });
  onMessageRetry = (cb: (d: { originalMessageId: string; chatId: string; senderId: string; senderDeviceId: number }) => void) =>
    this.on('MESSAGE_RETRY', (data: { type: string; payload: { originalMessageId: string; chatId: string; senderId: string; senderDeviceId: number } }) => {
      cb(data.payload);
    });
  onReadEvent = (cb: (payload: { chatId: string }) => void) => this.on('read', cb);
  onReadAck = (cb: (payload: { chatId: string; unreadCount?: number }) => void) => this.on('read_ack', cb);

  // ==================== Group Message Event Handlers ====================

  /**
   * Listen for incoming group messages
   */
   onGroupMessage = (cb: (d: {
     chatId: string;
     content: string;
     senderUserId: string;
     senderDeviceId: string;
     messageId: string;
     timestamp: number;
     senderKeyId?: string;
     replyTo?: string;
     attachments?: WSAttachment[];
     senderKeyDistribution?: string;
     unreadCount?: number;
     isPending?: boolean;
     isSelfDelivery?: boolean;
     metadata?: Record<string, unknown>;
   }) => void) => this.on('group_message', (data: { type: string; payload: {
     chatId: string;
     content: string;
     senderUserId: string;
     senderDeviceId: string;
     messageId: string;
     timestamp: number;
     senderKeyId?: string;
     replyTo?: string;
     attachments?: WSAttachment[];
     senderKeyDistribution?: string;
     unreadCount?: number;
     isPending?: boolean;
     isSelfDelivery?: boolean;
     metadata?: Record<string, unknown>;
   } }) => {
     cb(data.payload);
   });

  /**
   * Listen for group key update notifications
   */
  onGroupKeyUpdate = (cb: (d: {
    chatId: string;
    senderUserId: string;
    senderDeviceId: string;
    senderKeyId: string;
    senderKey: string;
    reason: 'member_joined' | 'member_left' | 'admin_changed';
  }) => void) => this.on('group_key_update', (data: { type: string; payload: {
    chatId: string;
    senderUserId: string;
    senderDeviceId: string;
    senderKeyId: string;
    senderKey: string;
    reason: 'member_joined' | 'member_left' | 'admin_changed';
  } }) => {
    cb(data.payload);
  });

  /**
   * Listen for group sync (Sender Key sync between own devices)
   */
  onGroupSync = (cb: (d: {
    chatId: string;
    senderUserId: string;
    senderKeyId: string;
    senderKey: string;
    senderKeySignature?: string;
  }) => void) => this.on('group_sync', (data: { type: string; payload: {
    chatId: string;
    senderUserId: string;
    senderKeyId: string;
    senderKey: string;
    senderKeySignature?: string;
  } }) => {
    cb(data.payload);
  });

  /**
   * Listen for group message acknowledgments
   */
  onGroupMessageAck = (cb: (d: { messageId: string; chatId: string; status: 'received' | 'delivered' }) => void) =>
    this.on('group_message_ack', (data: { type: string; payload: { messageId: string; chatId: string; status: 'received' | 'delivered' } }) => {
      cb(data.payload);
    });

  // ==================== P2P Sync Event Handlers ====================

  /**
   * Listen for sync_request from other devices
   * Called when another device requests history
   */
  onSyncRequest = (cb: (d: { requestingDeviceId: string; requestingSignalDeviceId?: number; targetDeviceId?: string; vectorClock: Record<string, number> }) => void) =>
    this.on('sync_request', (data: { type: string; payload: { requestingDeviceId: string; requestingSignalDeviceId?: number; targetDeviceId?: string; vectorClock: Record<string, number> } }) => {
      cb(data.payload);
    });

  /**
   * Listen for sync_history from other devices
   * Called when receiving encrypted history
   */
  onSyncHistory = (cb: (d: { targetDeviceId: string; senderDeviceId: string; senderSignalDeviceId?: number; encryptedHistory: string; vectorClock: Record<string, number> }) => void) =>
    this.on('sync_history', (data: { type: string; payload: { targetDeviceId: string; senderDeviceId: string; senderSignalDeviceId?: number; encryptedHistory: string; vectorClock: Record<string, number> } }) => {
      cb(data.payload);
    });

  /**
   * Listen for sync_ack from other devices
   * Called when sync is acknowledged
   */
  onSyncAck = (cb: (d: { deviceId: string; newVectorClock: Record<string, number> }) => void) =>
    this.on('sync_ack', (data: { type: string; payload: { deviceId: string; newVectorClock: Record<string, number> } }) => {
      cb(data.payload);
    });

  /**
   * Listen for device_online notifications
   * Called when another device comes online
   */
  onDeviceOnline = (cb: (d: { userId: string; deviceId: string; signalDeviceId: number; deviceName?: string }) => void) =>
    this.on('device_online', (data: { type: string; payload: { userId: string; deviceId: string; signalDeviceId: number; deviceName?: string } }) => {
      cb(data.payload);
    });

  // ==================== Two-Phase Sync Event Handlers ====================

  /**
   * Listen for sync_invite from new devices
   * Called when a new device requests history sync
   */
  onSyncInvite = (cb: (d: { invitingDeviceId: string; invitingDeviceName?: string; timestamp: number }) => void) =>
    this.on('sync_invite', (data: { type: string; payload: { invitingDeviceId: string; invitingDeviceName?: string; timestamp: number } }) => {
      cb(data.payload);
    });

  /**
   * Listen for sync_accept from devices that accepted sync
   * Called when a device accepts our sync invite
   */
  onSyncAccept = (cb: (d: { acceptingDeviceId: string; targetDeviceId: string; timestamp: number }) => void) =>
    this.on('sync_accept', (data: { type: string; payload: { acceptingDeviceId: string; targetDeviceId: string; timestamp: number } }) => {
      cb(data.payload);
    });

  /**
   * Listen for sync_cancel from server
   * Called when another device accepted the invite (we should close dialog)
   */
  onSyncCancel = (cb: (d: { invitingDeviceId: string; acceptedByDeviceId: string; reason?: string }) => void) =>
    this.on('sync_cancel', (data: { type: string; payload: { invitingDeviceId: string; acceptedByDeviceId: string; reason?: string } }) => {
      cb(data.payload);
    });

  /**
   * Listen for sync_reject from devices that rejected sync
   * Called when a device rejects our sync invite
   */
  onSyncReject = (cb: (d: { rejectingDeviceId: string; targetDeviceId: string; timestamp: number }) => void) =>
    this.on('sync_reject', (data: { type: string; payload: { rejectingDeviceId: string; targetDeviceId: string; timestamp: number } }) => {
      cb(data.payload);
    });

  /**
   * Send sync_request to request history from other devices
   */
  sendSyncRequest = async (requestingDeviceId: string, vectorClock: Record<string, number>) => {
    void this.sendMessage({
      type: 'sync_request',
      payload: { requestingDeviceId, vectorClock },
    });
  };

  /**
   * Send sync_history to another device
   */
  sendSyncHistory = async (targetDeviceId: string, senderDeviceId: string, encryptedHistory: string, vectorClock: Record<string, number>) => {
    void this.sendMessage({
      type: 'sync_history',
      payload: { targetDeviceId, senderDeviceId, encryptedHistory, vectorClock },
    });
  };

  /**
   * Send sync_ack to acknowledge sync completion
   */
  sendSyncAck = async (deviceId: string, newVectorClock: Record<string, number>) => {
    void this.sendMessage({
      type: 'sync_ack',
      payload: { deviceId, newVectorClock },
    });
  };
}

/**
 * Public types of the WebSocket context (interface + message handler).
 * Extracted from WebSocketContext.tsx (RULES.md §1.11).
 */

import type { CommandBus } from '@/lib/command-bus';
import type { P2PSyncManager, SyncStatus } from '@/lib/sync';
import type { WSMessageStatusPayload, WSNewMessagePayload } from '@/types';
import type {
  WSAttachment,
  WSDeviceOnlinePayload,
  WSPresenceUpdatePayload,
  WSReadAckPayload,
  WSReadEventPayload,
  WSSyncAcceptPayload,
  WSSyncCancelPayload,
  WSSyncHistoryPayload,
  WSSyncInvitePayload,
  WSSyncRejectPayload,
  WSSyncRequestPayload,
} from '@/types/websocket';

export type MessageHandler = (data: unknown) => void;

export interface WebSocketContextType {
  isConnected: boolean;
  isConnecting: boolean;
  connect: () => Promise<void>;
  disconnect: () => void;
  send: (type: string, payload: unknown) => Promise<void>;
  subscribe: (type: string, handler: MessageHandler) => () => void;
  sendTyping: (chatId: string, isTyping: boolean) => void;
  sendMarkRead: (chatId: string, messageIds?: string[]) => void;
    sendMultiDeviceMessage: (
       chatId: string,
       recipientId: string,
       recipientMessages: { deviceId: number; content: string; messageType: number }[],
       senderMessages?: { deviceId: number; content: string; messageType: number }[],
       attachments?: WSAttachment[],
       replyTo?: string,
       metadata?: Record<string, unknown>
     ) => Promise<string>;
    sendGroupMessage: (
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
    ) => Promise<string>;
  sendSessionSync: (userId: string, deviceId: number, reason: 'session_refresh' | 'new_device' | 'retry_request') => void;
  sendMessageRetryRequest: (originalMessageId: string, chatId: string, senderId: string, senderDeviceId: number) => void;
  /**
   * Send `message_ack` for a pending message — confirms receipt + decryption.
   * Server deletes the pending row from DB only after this ACK.
   */
  sendMessageAck: (messageId: string) => void;
  // Event subscriptions
  onMessage: (callback: (data: unknown) => void) => () => void;
  onNewMessage: (callback: (data: WSNewMessagePayload) => void) => () => void;
  onMessageDelivered: (callback: (data: WSMessageStatusPayload) => void) => () => void;
  onMessageRead: (callback: (data: WSMessageStatusPayload) => void) => () => void;
  onUserOnline: (callback: (data: { userId: string }) => void) => () => void;
  onUserOffline: (callback: (data: { userId: string }) => void) => () => void;
  onSessionSync: (callback: (data: { userId: string; deviceId: number; reason: string }) => void) => () => void;
  onMessageRetry: (callback: (data: { originalMessageId: string; chatId: string; senderId: string; senderDeviceId: number }) => void) => () => void;
  onReadEvent: (callback: (data: WSReadEventPayload) => void) => () => void;
  onReadAck: (callback: (data: WSReadAckPayload) => void) => () => void;
  onPresence: (callback: (data: WSPresenceUpdatePayload) => void) => () => void;
  // P2P Sync
  p2pSyncManager: P2PSyncManager | null;
  syncStatus: SyncStatus;
  requestSync: () => Promise<void>;
  onSyncRequest: (callback: (data: WSSyncRequestPayload) => void) => () => void;
  onSyncHistory: (callback: (data: WSSyncHistoryPayload) => void) => () => void;
  onDeviceOnline: (callback: (data: WSDeviceOnlinePayload) => void) => () => void;
  // Two-phase sync events
  onSyncInvite: (callback: (data: WSSyncInvitePayload) => void) => () => void;
  onSyncAccept: (callback: (data: WSSyncAcceptPayload) => void) => () => void;
  onSyncCancel: (callback: (data: WSSyncCancelPayload) => void) => () => void;
  onSyncReject: (callback: (data: WSSyncRejectPayload) => void) => () => void;
  // Command Bus
  commandBus: CommandBus | null;
}


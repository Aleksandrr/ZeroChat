/**
 * Typed WS event-subscription helpers for WebSocketContext: thin wrappers
 * around the client's on* methods that track every unsubscribe callback in
 * the provider's unsubsRef (drained at unmount). Extracted from
 * WebSocketContext.tsx (RULES.md §1.11); behavior preserved verbatim.
 */

import type React from 'react';

import type { WebSocketClientInterface } from '@/lib/websocket';
import type { WSMessageStatusPayload, WSNewMessagePayload } from '@/types';
import type {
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

export interface WsSubscriptionHelpers {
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
  onSyncRequest: (callback: (data: WSSyncRequestPayload) => void) => () => void;
  onSyncHistory: (callback: (data: WSSyncHistoryPayload) => void) => () => void;
  onDeviceOnline: (callback: (data: WSDeviceOnlinePayload) => void) => () => void;
  onSyncInvite: (callback: (data: WSSyncInvitePayload) => void) => () => void;
  onSyncAccept: (callback: (data: WSSyncAcceptPayload) => void) => () => void;
  onSyncCancel: (callback: (data: WSSyncCancelPayload) => void) => () => void;
  onSyncReject: (callback: (data: WSSyncRejectPayload) => void) => () => void;
}

export function createWsSubscriptionHelpers(
  ws: WebSocketClientInterface,
  unsubsRef: React.RefObject<(() => void)[]>,
): WsSubscriptionHelpers {
  /** Register + remember the unsubscribe for the unmount drain. */
  function track(unsub: () => void): () => void {
    unsubsRef.current.push(unsub);
    return unsub;
  }

  return {
    onMessage: (callback: (data: unknown) => void) =>
      track(ws.onMessage(callback)),
    onNewMessage: (callback: (data: WSNewMessagePayload) => void) =>
      track(ws.onNewMessage(callback as (data: unknown) => void)),
    onMessageDelivered: (callback: (data: WSMessageStatusPayload) => void) =>
      track(ws.onMessageDelivered(callback as (data: unknown) => void)),
    onMessageRead: (callback: (data: WSMessageStatusPayload) => void) =>
      track(ws.onMessageRead(callback as (data: unknown) => void)),
    onUserOnline: (callback: (data: { userId: string }) => void) =>
      track(ws.onUserOnline(callback)),
    onUserOffline: (callback: (data: { userId: string }) => void) =>
      track(ws.onUserOffline(callback)),
    onSessionSync: (callback: (data: { userId: string; deviceId: number; reason: string }) => void) =>
      track(ws.onSessionSync(callback)),
    onMessageRetry: (callback: (data: { originalMessageId: string; chatId: string; senderId: string; senderDeviceId: number }) => void) =>
      track(ws.onMessageRetry(callback)),
    onReadEvent: (callback: (data: WSReadEventPayload) => void) =>
      track(ws.onReadEvent(callback as (data: unknown) => void)),
    onReadAck: (callback: (data: WSReadAckPayload) => void) =>
      track(ws.onReadAck(callback as (data: unknown) => void)),
    onPresence: (callback: (data: WSPresenceUpdatePayload) => void) =>
      track(ws.onPresence(callback as (data: { userId: string; status: 'online' | 'offline' }) => void)),
    onSyncRequest: (callback: (data: WSSyncRequestPayload) => void) =>
      track(ws.onSyncRequest(callback)),
    onSyncHistory: (callback: (data: WSSyncHistoryPayload) => void) =>
      track(ws.onSyncHistory(callback)),
    onDeviceOnline: (callback: (data: WSDeviceOnlinePayload) => void) =>
      track(ws.onDeviceOnline(callback)),
    onSyncInvite: (callback: (data: WSSyncInvitePayload) => void) =>
      track(ws.onSyncInvite(callback as (data: { invitingDeviceId: string; invitingDeviceName?: string; timestamp: number }) => void)),
    onSyncAccept: (callback: (data: WSSyncAcceptPayload) => void) =>
      track(ws.onSyncAccept(callback as (data: { acceptingDeviceId: string; targetDeviceId: string; timestamp: number }) => void)),
    onSyncCancel: (callback: (data: WSSyncCancelPayload) => void) =>
      track(ws.onSyncCancel(callback as (data: { invitingDeviceId: string; acceptedByDeviceId: string; reason?: string }) => void)),
    onSyncReject: (callback: (data: WSSyncRejectPayload) => void) =>
      track(ws.onSyncReject(callback as (data: { rejectingDeviceId: string; targetDeviceId: string; timestamp: number }) => void)),
  };
}

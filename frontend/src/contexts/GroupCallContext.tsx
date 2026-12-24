/**
 * GroupCallContext — React context for the UNIFIED LiveKit call engine
 * (1:1 PRIVATE + GROUP chats) with E2EE media.
 *
 * Provides:
 *   - startGroupCall(chat, callType) — initiate a call (any chat type)
 *   - acceptGroupCall() / declineGroupCall() — respond to a ring
 *   - leaveGroupCall() — leave (call continues for others)
 *   - endGroupCall() — end for everyone (initiator only)
 *   - toggleMute() / toggleCamera()
 *   - call state (idle/ringing/joining/active), participants, duration
 *   - E2EE status (media is end-to-end encrypted)
 *
 * E2EE FLOW (insertable streams / SFrame):
 *   1. Initiator generates a 32-byte room key
 *   2. The key travels to the chat through the REGULAR Signal-encrypted
 *      message channel (multi_message for private, group_message for
 *      groups) — the server only sees ciphertext (call-key-transport.ts)
 *   3. The WS call_group_* events only carry the social layer (ring/
 *      join/leave) — no secrets ever transit the relay
 *   4. On accept, the callee resolves the key from the key buffer, the
 *      `zerochat:call-key` window event (dispatched by the message
 *      handlers when they decrypt a callEvent) or the stored message
 *      history, then arms livekit-client's ExternalE2EEKeyProvider with
 *      it BEFORE publishing/subscribing any track
 */

import type React from 'react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';

import { toast } from '@/components/ui/toast';
import { useAuth } from '@/contexts/AuthContext';
import { establishedSessions, useSignal } from '@/contexts/SignalContext';
import { useWebSocketContext } from '@/contexts/WebSocketContext';
import { t } from '@/i18n';
import { sendCallKeyMessage } from '@/lib/livekit/call-key-transport';
import {
  CALL_KEY_EVENT,
  type CallKeyEventPayload,
  decodeCallKey,
  encodeCallKey,
  findCallKeyEvent,
  generateCallKey,
  waitForCallKey,
} from '@/lib/livekit/e2ee-keys';
// GroupCallManager is imported DYNAMICALLY inside connectToRoom: the
// livekit call stack must stay out of the initial payload (bundle §10.2).
import type {
  GroupCallManager,
  GroupCallParticipant,
  GroupCallState,
  GroupCallType,
} from '@/lib/livekit/GroupCallManager';
import { fetchLiveKitToken } from '@/lib/livekit/token-fetch';
import { apiBundleToPreKeyBundle } from '@/lib/signal/utils/bundle-converter';
import { uint8ArrayToBase64 } from '@/lib/utils/buffer';
import { chatService } from '@/services/chat';
import type { Chat } from '@/types';

import { useGroupCallSignaling } from './group-call-signaling';

export interface GroupCallInvite {
  callId: string;
  chatId: string;
  chatName: string | null;
  callerId: string;
  callerName: string;
  callType: GroupCallType;
  /** Members that announced themselves via call_group_join. */
  participants: { userId: string; username: string }[];
}

export type CallE2EEStatus = 'enabled' | 'disabled' | 'unsupported';

interface GroupCallContextType {
  groupCallState: GroupCallState | 'ringing';
  /** Present while ringing (an invite is showing). */
  invite: GroupCallInvite | null;
  /** True while this client is in an active call it initiated. */
  isHost: boolean;
  participants: GroupCallParticipant[];
  callType: GroupCallType | null;
  duration: number;
  isMuted: boolean;
  isCameraOff: boolean;
  /** E2EE media status of the current call (null when not in a call). */
  e2eeStatus: CallE2EEStatus | null;
  /** Display title of the current call (chat or peer name). */
  callTitle: string | null;
  startGroupCall: (chat: Chat, callType: GroupCallType) => Promise<void>;
  acceptGroupCall: () => Promise<void>;
  declineGroupCall: () => void;
  leaveGroupCall: () => void;
  endGroupCall: () => void;
  toggleMute: () => void;
  toggleCamera: () => void;
}

const GroupCallContext = createContext<GroupCallContextType | null>(null);

export function GroupCallProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const { send, subscribe, sendMultiDeviceMessage, sendGroupMessage } = useWebSocketContext();
  const signal = useSignal();

  const [groupCallState, setGroupCallState] = useState<GroupCallState | 'ringing'>('idle');
  const [invite, setInvite] = useState<GroupCallInvite | null>(null);
  const [participants, setParticipants] = useState<GroupCallParticipant[]>([]);
  const [callType, setCallType] = useState<GroupCallType | null>(null);
  const [duration, setDuration] = useState(0);
  const [isMuted, setIsMuted] = useState(false);
  const [isCameraOff, setIsCameraOff] = useState(false);
  const [isHost, setIsHost] = useState(false);
  const [e2eeStatus, setE2eeStatus] = useState<CallE2EEStatus | null>(null);
  const [callTitle, setCallTitle] = useState<string | null>(null);

  const managerRef = useRef<GroupCallManager | null>(null);
  /** The call this client is connected to (join/leave/end routing). */
  const currentCallRef = useRef<{ callId: string; chatId: string; callerId: string } | null>(null);
  const inviteRef = useRef<GroupCallInvite | null>(null);
  /** Decrypted room keys received while online (also feeds waitForCallKey). */
  const keyBufferRef = useRef(new Map<string, CallKeyEventPayload>());
  const ringTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const durationTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => { inviteRef.current = invite; }, [invite]);
  useEffect(() => { setDuration(0); }, [groupCallState]);

  const stopTimers = useCallback(() => {
    if (ringTimerRef.current) {
      clearTimeout(ringTimerRef.current);
      ringTimerRef.current = null;
    }
    if (durationTimerRef.current) {
      clearInterval(durationTimerRef.current);
      durationTimerRef.current = null;
    }
  }, []);

  /** Full local reset (idempotent — safe to call from multiple paths). */
  const reset = useCallback(() => {
    stopTimers();
    currentCallRef.current = null;
    managerRef.current = null;
    setInvite(null);
    setParticipants([]);
    setCallType(null);
    setIsMuted(false);
    setIsCameraOff(false);
    setIsHost(false);
    setE2eeStatus(null);
    setCallTitle(null);
    setGroupCallState('idle');
  }, [stopTimers]);

  // ==================== LiveKit room lifecycle ====================

  const connectToRoom = useCallback(async (
    targetCallId: string,
    chat: Chat,
    callerId: string,
    type: GroupCallType,
    e2eeKey?: ArrayBuffer,
    title?: string | null,
  ) => {
    const { token, url } = await fetchLiveKitToken(chat.id);
    // Lazy: the livekit call stack loads only when a call actually starts.
    const { GroupCallManager: CallRoomManager } = await import(
      '@/lib/livekit/GroupCallManager'
    );
    const manager = new CallRoomManager({
      onParticipantsChange: setParticipants,
      onStateChange: (state) => {
        setGroupCallState((prev) => {
          // The room reports 'ended' both on our own leave() (handled by
          // reset) and on unexpected disconnects (onDisconnected below) —
          // don't clobber a ringing invite with transient room states.
          if (prev === 'ringing') return prev;
          return state;
        });
      },
      onDisconnected: (reason) => {
        toast.error(t('call.disconnected'), reason ? t('call.disconnectReason', { reason }) : undefined);
        reset();
      },
      onError: (error) => {
        console.error('[GroupCallContext] room error:', error);
      },
      onE2EEChanged: (enabled) => {
        setE2eeStatus(enabled === null ? 'unsupported' : enabled ? 'enabled' : 'disabled');
        if (enabled === null) {
          toast.warning(
            t('call.e2eeUnsupported'),
            t('call.e2eeUnsupportedHint'),
          );
        }
      },
      onE2EEError: (error, participantIdentity) => {
        toast.error(
          t('call.decryptError'),
          participantIdentity
            ? t('call.decryptParticipantError', { error: error.message })
            : error.message,
        );
      },
    });
    managerRef.current = manager;
    currentCallRef.current = { callId: targetCallId, chatId: chat.id, callerId };
    setCallType(type);
    setIsHost(!!user && callerId === user.id);
    setE2eeStatus(e2eeKey ? 'enabled' : 'disabled');
    setCallTitle(title ?? chat.name ?? null);
    await manager.connect(url, token, type, e2eeKey);

    // Duration timer while connected.
    setGroupCallState('active');
    durationTimerRef.current = setInterval(() => setDuration((d) => d + 1), 1000);
  }, [reset, user]);

  // ==================== E2EE key transport ====================

  const deliverCallKey = useCallback(async (
    chat: Chat,
    payload: CallKeyEventPayload,
  ): Promise<void> => {
    await sendCallKeyMessage(chat, payload, {
      getUserId: () => user?.id,
      getRecipientId: () =>
        chat.participants.find((p) => p.id !== user?.id)?.id ?? chat.participants[0]?.id,
      sendMultiDeviceMessage,
      sendGroupMessage,
      signal: {
        hasSession: signal.hasSession,
        processPreKeyBundle: signal.processPreKeyBundle,
        encrypt: signal.encrypt,
        initializeSenderKey: signal.initializeSenderKey,
        encryptGroupMessage: signal.encryptGroupMessage,
        getDeviceId: signal.getDeviceId,
      },
      arrayBufferToBase64: uint8ArrayToBase64,
      getPreKeyBundle: (userId, deviceId) => chatService.getPreKeyBundle(userId, deviceId),
      apiBundleToPreKeyBundle,
      getRecipientDevices: (userId) => chatService.getRecipientDevices(userId),
      establishedSessions,
    });
  }, [signal, sendMultiDeviceMessage, sendGroupMessage, user]);

  // ==================== Actions ====================

  const startGroupCall = useCallback(async (chat: Chat, type: GroupCallType) => {
    if (currentCallRef.current || inviteRef.current) {
      toast.error(t('call.alreadyInCallError'), t('call.finishCurrentFirst'));
      return;
    }
    const callId = crypto.randomUUID();
    setGroupCallState('joining');

    try {
      // 1. Generate the E2EE room key and deliver it through the
      //    Signal-encrypted message channel FIRST — members must be able
      //    to decrypt before they accept. The key never transits the
      //    server in the clear.
      const key = generateCallKey();
      const keyPayload: CallKeyEventPayload = {
        kind: 'call_key',
        callId,
        chatId: chat.id,
        key: encodeCallKey(key),
        keyIndex: 0,
        callType: type,
        callerId: user?.id ?? '',
        createdAt: Date.now(),
      };
      await deliverCallKey(chat, keyPayload);
      // We generated the key — it is immediately usable locally.
      keyBufferRef.current.set(callId, keyPayload);

      // 2. Ring everyone (WS relay — social layer only, no secrets).
      void send('call_group_start', {
        callId,
        chatId: chat.id,
        callerId: user?.id,
        callerName: user?.username,
        callType: type,
      });

      // 3. Join the room ourselves with the key armed.
      await connectToRoom(callId, chat, user?.id ?? '', type, key, chat.name);
    } catch (err) {
      console.error('[GroupCallContext] startGroupCall failed:', err);
      const msg = err instanceof Error && err.name === 'NotAllowedError'
        ? t('call.micDenied')
        : err instanceof Error && err.name === 'NotFoundError'
          ? t('call.devicesNotFound')
          : err instanceof Error ? err.message : t('call.startFailed');
      toast.error(t('call.errorTitle'), msg);
      // Tell members the call is off before cleaning up locally.
      if (currentCallRef.current) {
        void send('call_group_end', { callId, chatId: chat.id });
      }
      reset();
    }
  }, [connectToRoom, deliverCallKey, reset, send, user]);

  /** Resolve the room key for a call: buffer → history → live event. */
  const resolveCallKey = useCallback(async (
    chat: Chat,
    targetCallId: string,
  ): Promise<ArrayBuffer | null> => {
    // 1. In-memory buffer (keys received while this tab was online).
    const buffered = keyBufferRef.current.get(targetCallId);
    if (buffered) return decodeCallKey(buffered.key);

    // 2. Live event wait — the ring usually beats the key message by a
    //    few hundred milliseconds.
    const fromEvent = await waitForCallKey(targetCallId, keyBufferRef.current);
    if (fromEvent) return decodeCallKey(fromEvent.key);

    // 3. History scan (late join after a page reload — the key message
    //    is in the stored, decrypted chat history).
    try {
      const { getRecentMessages } = await import('@/lib/messages');
      const recent = await getRecentMessages(chat.id, 60);
      const found = findCallKeyEvent(
        recent.map((m) => ({
          content: m.content,
          type: m.type,
          senderId: m.senderId,
          timestamp: m.timestamp,
          metadata: m.metadata as { callEvent?: unknown } | undefined,
        })),
        targetCallId,
      );
      if (found) return decodeCallKey(found.key);
    } catch (e) {
      console.warn('[GroupCallContext] history key lookup failed:', e);
    }

    return null;
  }, []);

  const acceptGroupCall = useCallback(async () => {
    const current = inviteRef.current;
    if (!current || !user) return;
    const { callId, chatId, callerId, callType: type, chatName } = current;
    setGroupCallState('joining');
    stopTimers(); // stop the ring
    try {
      // The chat object is needed for the token + key lookup. Reconstruct
      // a minimal one (type unknown here → the token endpoint only needs
      // the chatId; the history scan also keys off chatId).
      const chatStub: Chat = {
        id: chatId,
        name: chatName ?? undefined,
        type: 'group',
        participants: [],
        createdAt: '',
        updatedAt: '',
      };

      const key = await resolveCallKey(chatStub, callId);
      if (!key) {
        toast.error(
          t('call.keyDecryptFailed'),
          t('call.keyNotDelivered'),
        );
        reset();
        return;
      }

      void send('call_group_join', { callId });
      await connectToRoom(callId, chatStub, callerId, type, key, chatName || current.callerName);
      setInvite(null);
    } catch (err) {
      console.error('[GroupCallContext] acceptGroupCall failed:', err);
      const msg = err instanceof Error && err.name === 'NotAllowedError'
        ? t('call.micDenied')
        : err instanceof Error && err.name === 'NotFoundError'
          ? t('call.devicesNotFound')
          : err instanceof Error ? err.message : t('call.joinFailed');
      toast.error(t('common.error'), msg);
      reset();
    }
  }, [connectToRoom, reset, resolveCallKey, send, stopTimers, user]);

  const declineGroupCall = useCallback(() => {
    const current = inviteRef.current;
    if (!current) return;
    void send('call_group_decline', { callId: current.callId });
    reset();
  }, [reset, send]);

  const leaveGroupCall = useCallback(() => {
    const current = currentCallRef.current;
    const manager = managerRef.current;
    if (current) {
      void send('call_group_leave', { callId: current.callId });
    }
    void manager?.leave();
    reset();
  }, [reset, send]);

  const endGroupCall = useCallback(() => {
    const current = currentCallRef.current;
    const manager = managerRef.current;
    if (!current) return;
    void send('call_group_end', { callId: current.callId });
    void manager?.leave();
    reset();
  }, [reset, send]);

  const toggleMute = useCallback(() => {
    const manager = managerRef.current;
    if (!manager) return;
    void manager.toggleMute().then((muted) => setIsMuted(muted)).catch(() => undefined);
  }, []);

  const toggleCamera = useCallback(() => {
    const manager = managerRef.current;
    if (!manager) return;
    void manager.toggleCamera().then((off) => setIsCameraOff(off)).catch(() => undefined);
  }, []);

  // Tear everything down on unmount / logout.
  useEffect(() => {
    return () => {
      const current = currentCallRef.current;
      if (current) {
        void send('call_group_leave', { callId: current.callId });
      }
      void managerRef.current?.leave();
      stopTimers();
    };
  }, [send, stopTimers]);

  // ==================== E2EE key intake (window events) ====================

  // The message handlers (useChatWebSocket / useGroupChat) dispatch
  // `zerochat:call-key` after decrypting a callEvent — buffer every key
  // so accepts/late-joins can resolve it instantly.
  useEffect(() => {
    const onKey = (e: Event) => {
      const detail = (e as CustomEvent<CallKeyEventPayload>).detail;
      if (detail?.callId) {
        keyBufferRef.current.set(detail.callId, detail);
      }
    };
    window.addEventListener(CALL_KEY_EVENT, onKey);
    return () => window.removeEventListener(CALL_KEY_EVENT, onKey);
  }, []);

  // ==================== WS signaling events ====================

  useGroupCallSignaling({
    subscribe,
    send,
    userId: user?.id,
    inviteRef,
    currentCallRef,
    ringTimerRef,
    managerRef,
    stopTimers,
    reset,
    setInvite,
    setGroupCallState,
  });

  return (
    <GroupCallContext.Provider value={{
      groupCallState,
      invite,
      isHost,
      participants,
      callType,
      duration,
      isMuted,
      isCameraOff,
      e2eeStatus,
      callTitle,
      startGroupCall,
      acceptGroupCall,
      declineGroupCall,
      leaveGroupCall,
      endGroupCall,
      toggleMute,
      toggleCamera,
    }}>
      {children}
    </GroupCallContext.Provider>
  );
}

export function useGroupCall(): GroupCallContextType {
  const ctx = useContext(GroupCallContext);
  if (!ctx) throw new Error('useGroupCall must be used within GroupCallProvider');
  return ctx;
}

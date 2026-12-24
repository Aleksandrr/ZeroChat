/**
 * CallContext — React context for WebRTC call management.
 *
 * Provides:
 *   - startCall(userId, callType) — initiate a call
 *   - acceptCall() — accept incoming call
 *   - rejectCall() — reject incoming call
 *   - endCall() — end current call
 *   - toggleMute() / toggleCamera() / flipCamera()
 *   - call state (idle, offering, incoming, connecting, active)
 *   - local/remote video refs for rendering
 *   - e2eeStatus — media encryption state of the current call (iter58)
 *
 * Subscribes to WebSocket call signaling events (call_offer, call_answer,
 * call_end, call_reject, call_busy) and routes them to CallManager.
 *
 * E2EE (iter58, privacy-audit P1-5): 1:1 media rides the SFU encrypted
 * with a per-call SFrame room key. The caller generates the key and sends
 * it through the REGULAR Signal-encrypted chat channel (multi_message —
 * the server only ever sees ciphertext) BEFORE ringing; the offer carries
 * an `e2ee` flag so the callee knows a key is expected. On accept the
 * callee resolves the key (in-memory buffer → live window event → stored
 * decrypted history) and arms it BEFORE any track flows. Fail-closed on
 * both sides: no delivered key → no encrypted call.
 */

import type React from 'react';

/** Payloads of `call_*` signaling events relayed by the server. */
interface CallSignalPayload {
  callId?: string;
  callerId?: string;
  callerName?: string;
  callType?: 'audio' | 'video';
  sdp?: string;
  answer?: string;
  candidate?: string;
  chatId?: string;
  /** iter58: true when the caller delivered an E2EE room key. */
  e2ee?: boolean;
}
interface CallSignalMessage { payload?: CallSignalPayload }


import { createContext, useCallback, useContext, useEffect, useRef,useState } from 'react';

import { toast } from '@/components/ui/toast';
import { useAuth } from '@/contexts/AuthContext';
import type { CallE2EEStatus } from '@/contexts/GroupCallContext';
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
import { apiBundleToPreKeyBundle } from '@/lib/signal/utils/bundle-converter';
import { uint8ArrayToBase64 } from '@/lib/utils/buffer';
import { uuid } from '@/lib/utils/uuid';
import type { CallManager, CallState, CallType } from '@/lib/webrtc/CallManager';
import { fetchCallToken } from '@/services/calls';
import { chatService } from '@/services/chat';
import type { Chat } from '@/types';

interface IncomingCallData {
  callId: string;
  callerId: string;
  callerName: string;
  callType: CallType;
  sdp?: string;
  chatId?: string;
  /** iter58: the caller delivered an E2EE room key for this call. */
  e2ee?: boolean;
}

interface CallContextType {
  callState: CallState;
  callType: CallType | null;
  remoteUserName: string;
  callDuration: number;
  incomingCall: IncomingCallData | null;
  localVideoRef: React.RefObject<HTMLVideoElement | null>;
  remoteVideoRef: React.RefObject<HTMLVideoElement | null>;
  isMuted: boolean;
  isCameraOff: boolean;
  /** Media encryption state of the current call (null when idle). */
  e2eeStatus: CallE2EEStatus | null;
  startCall: (userId: string, userName: string, callType: CallType, chatId?: string, chat?: Chat) => Promise<void> | void;
  acceptCall: () => Promise<void> | void;
  rejectCall: () => void;
  endCall: () => void;
  toggleMute: () => void;
  toggleCamera: () => void;
  flipCamera: () => void;
}

const CallContext = createContext<CallContextType | null>(null);

export function CallProvider({ children }: { children: React.ReactNode }) {
  const { user } = useAuth();
  const { send, subscribe, sendMultiDeviceMessage, sendGroupMessage } = useWebSocketContext();
  const signal = useSignal();
  const [callState, setCallState] = useState<CallState>('idle');
  const [callType, setCallType] = useState<CallType | null>(null);
  const [remoteUserName, setRemoteUserName] = useState('');
  const [callDuration, setCallDuration] = useState(0);
  const [incomingCall, setIncomingCall] = useState<IncomingCallData | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [isCameraOff, setIsCameraOff] = useState(false);
  const [e2eeStatus, setE2eeStatus] = useState<CallE2EEStatus | null>(null);

  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const callManagerRef = useRef<CallManager | null>(null);
  // Mirror incomingCall into a ref so the subscribe effect can read the latest
  // value without re-subscribing on every state change (which would drop
  // WebSocket messages during the re-subscribe window).
  const incomingCallRef = useRef<IncomingCallData | null>(null);
  /** Decrypted E2EE room keys received while online (iter58). */
  const keyBufferRef = useRef(new Map<string, CallKeyEventPayload>());
  useEffect(() => {
    incomingCallRef.current = incomingCall;
  }, [incomingCall]);

  // Initialize CallManager (LiveKit transport).
  // Bundle-budget compensation (feature 2026-12-23): CallManager is ~20 KB
  // of WebRTC orchestration used only when a call actually starts — it is
  // dynamically imported here, keeping it out of the initial payload.
  // Every access to callManagerRef is null-guarded (`?.`), so a call
  // signaling packet that races the chunk load is treated exactly like
  // "manager not ready" (busy/reject paths already handle that).
  useEffect(() => {
    let cancelled = false;
    const isMobile = window.matchMedia('(max-width: 768px)').matches;
    const bootManager = async () => {
      const { CallManager: CallManagerCtor } = await import('@/lib/webrtc/CallManager');
      if (cancelled) return;
      callManagerRef.current = new CallManagerCtor({
      onSendOffer: (callId, remoteUserId, type, chatId, e2ee) => {
        void send('call_offer', {
          callId, recipientId: remoteUserId, callerId: user?.id,
          callerName: user?.username, callType: type, chatId, e2ee,
        });
      },
      onSendAnswer: (callId, remoteUserId) => {
        void send('call_answer', { callId, callerId: remoteUserId });
      },
      onSendEnd: (callId, remoteUserId, reason) => {
        void send('call_end', { callId, recipientId: remoteUserId, reason });
      },
      onSendReject: (callId, remoteUserId) => {
        void send('call_reject', { callId, callerId: remoteUserId });
      },
      onSendBusy: (callId, remoteUserId) => {
        void send('call_busy', { callId, callerId: remoteUserId });
      },
      onStateChange: (state) => setCallState(state),
      onRemoteStream: (stream) => {
        if (remoteVideoRef.current) {
          remoteVideoRef.current.srcObject = stream;
        }
      },
      // Local PiP: the acceptor's getUserMedia resolves after the state
      // transition — attach the stream the moment it exists, not on a
      // [callState] change (that effect misses the answering side).
      onLocalStream: (stream) => {
        if (localVideoRef.current) {
          localVideoRef.current.srcObject = stream;
        }
      },
      onCallDuration: (seconds) => setCallDuration(seconds),
      fetchCallToken: (callId) => fetchCallToken(callId),
      // iter58: E2EE arming outcome — drives the CallOverlay badge.
      onE2EEChanged: (enabled) => {
        setE2eeStatus(enabled === null ? 'unsupported' : enabled ? 'enabled' : 'disabled');
        if (enabled === null) {
          toast.warning(t('call.e2eeUnsupported'), t('call.e2eeUnsupportedHint'));
        }
      },
        onE2EEError: (error) => {
          toast.error(t('call.decryptError'), error.message);
        },
      }, isMobile);
    };
    void bootManager();

    return () => {
      cancelled = true;
      callManagerRef.current?.endCall('ended');
    };
  }, [send, user]);

  // Attach local stream to video element when it becomes available
  useEffect(() => {
    if (callState === 'connecting' || callState === 'active') {
      const stream = callManagerRef.current?.localMediaStream;
      if (stream && localVideoRef.current) {
        localVideoRef.current.srcObject = stream;
      }
    }
  }, [callState]);

  // Subscribe to call signaling events
  useEffect(() => {
    const unsubOffer = subscribe('call_offer', (msg: unknown) => {
      const p = (msg as CallSignalMessage).payload;
      // If already in a call OR already have an incoming call pending — send busy
      // and DO NOT overwrite incomingCall state. This prevents caller A from
      // being left without any answer when caller C sends a second offer.
      if (callManagerRef.current?.isInCall || incomingCallRef.current) {
        if (p?.callId && p?.callerId) {
          void send('call_busy', { callId: p.callId, callerId: p.callerId });
        }
        return;
      }
      setIncomingCall({
        callId: p?.callId ?? '',
        callerId: p?.callerId ?? '',
        callerName: p?.callerName ?? '',
        callType: p?.callType ?? 'audio',
        sdp: p?.sdp ?? '',
        chatId: p?.chatId ?? '',
        e2ee: p?.e2ee === true,
      });
    });

    const unsubAnswer = subscribe('call_answer', (msg: unknown) => {
      const payload = (msg as CallSignalMessage).payload;
      const currentCallId = callManagerRef.current?.currentSession?.callId;
      const incomingCallId = payload?.callId;
      // Filter out answers that belong to a different (stale) call
      if (incomingCallId && currentCallId && incomingCallId !== currentCallId) {
        return;
      }
      if (incomingCallId && !currentCallId) return;
      // The peer answered — join the LiveKit room (no SDP in SFU mode).
      void callManagerRef.current?.handleAnswer();
    });

    const unsubEnd = subscribe('call_end', (msg: unknown) => {
      const payload = (msg as CallSignalMessage).payload;
      const currentCallId = callManagerRef.current?.currentSession?.callId;
      const incomingCallId = payload?.callId;
      // Ignore call_end for a different call — protects against late/stale messages
      if (incomingCallId && currentCallId && incomingCallId !== currentCallId) {
        return;
      }
      // Use handleRemoteEnd (NOT endCall) — local teardown only, no echo
      // call_end back (cascade guard)
      callManagerRef.current?.handleRemoteEnd();
      setIncomingCall(null);
      setCallState('idle');
      setE2eeStatus(null);
    });

    const unsubReject = subscribe('call_reject', (msg: unknown) => {
      const payload = (msg as CallSignalMessage).payload;
      const currentCallId = callManagerRef.current?.currentSession?.callId;
      const incomingCallId = payload?.callId;
      if (incomingCallId && currentCallId && incomingCallId !== currentCallId) {
        return;
      }
      callManagerRef.current?.handleRemoteEnd();
      setIncomingCall(null);
      setCallState('idle');
      setE2eeStatus(null);
    });

    const unsubBusy = subscribe('call_busy', (msg: unknown) => {
      const payload = (msg as CallSignalMessage).payload;
      const currentCallId = callManagerRef.current?.currentSession?.callId;
      const incomingCallId = payload?.callId;
      if (incomingCallId && currentCallId && incomingCallId !== currentCallId) {
        return;
      }
      callManagerRef.current?.handleRemoteBusy();
      setIncomingCall(null);
      setCallState('idle');
      setE2eeStatus(null);
      toast.error(t('call.rejected'), t('call.busy'));
    });

    return () => {
      unsubOffer(); unsubAnswer();
      unsubEnd(); unsubReject(); unsubBusy();
    };
  }, [subscribe, send]);

  // ==================== E2EE key transport (iter58) ====================

  /** Deliver the room key through the Signal-encrypted chat channel —
   *  the server only ever sees ciphertext (see call-key-transport.ts). */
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

  /** Resolve the room key for a call: buffer → live event → history. */
  const resolveCallKey = useCallback(async (
    chatId: string,
    targetCallId: string,
  ): Promise<ArrayBuffer | null> => {
    // 1. In-memory buffer (keys received while this tab was online).
    const buffered = keyBufferRef.current.get(targetCallId);
    if (buffered) return decodeCallKey(buffered.key);

    // 2. Live event wait — the ring usually beats the key message by a
    //    few hundred milliseconds; multi_message delivery + wasm decrypt
    //    can take seconds on a cold session (live E2E iter58 caught a
    //    fail-closed reject at 3s). 8s keeps fail-closed semantics while
    //    covering the slow path.
    const fromEvent = await waitForCallKey(targetCallId, keyBufferRef.current, 8000);
    if (fromEvent) return decodeCallKey(fromEvent.key);

    // 3. History scan (late accept after a page reload — the key message
    //    is in the stored, decrypted chat history).
    try {
      const { getRecentMessages } = await import('@/lib/messages');
      const recent = await getRecentMessages(chatId, 60);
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
      console.warn('[CallContext] history key lookup failed:', e);
    }

    return null;
  }, []);

  // The incoming-message handlers dispatch `zerochat:call-key` after
  // decrypting a callEvent — buffer every key so accepts can resolve it
  // instantly (mirrors GroupCallContext).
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

  // ==================== Actions ====================

  const startCall = useCallback(async (userId: string, userName: string, type: CallType, chatId?: string, chat?: Chat) => {
    const callId = uuid();
    setCallType(type);
    setRemoteUserName(userName);
    setCallDuration(0);

    // E2EE (iter58): generate the room key and deliver it through the
    // Signal-encrypted channel FIRST — the peer must be able to decrypt
    // before the ring arrives. Fail-closed: without a delivered key there
    // is no encrypted call (and no ring).
    let e2eeKey: ArrayBuffer | undefined;
    if (chat && chatId && !chat.isGroup) {
      try {
        const key = generateCallKey();
        const keyPayload: CallKeyEventPayload = {
          kind: 'call_key',
          callId,
          chatId,
          key: encodeCallKey(key),
          keyIndex: 0,
          callType: type,
          callerId: user?.id ?? '',
          createdAt: Date.now(),
        };
        await deliverCallKey(chat, keyPayload);
        // We generated the key — immediately usable locally.
        keyBufferRef.current.set(callId, keyPayload);
        e2eeKey = key;
      } catch (err) {
        console.error('[CallContext] E2EE key delivery failed:', err);
        toast.error(t('call.errorTitle'), t('call.keyNotDelivered'));
        setCallState('idle');
        return;
      }
    }
    setE2eeStatus(e2eeKey ? 'enabled' : 'disabled');

    try {
      await callManagerRef.current?.startCall(callId, userId, userName, type, chatId, e2eeKey);
    } catch (err) {
      console.error('[CallContext] startCall failed:', err);
      const msg = err instanceof Error && err.name === 'NotAllowedError'
        ? t('call.micDenied')
        : err instanceof Error && err.name === 'NotFoundError'
          ? t('call.devicesNotFound')
          : t('call.startFailed');
      toast.error(t('call.errorTitle'), msg);
      setCallState('idle');
    }
  }, [deliverCallKey, user]);

  const acceptCall = useCallback(async () => {
    if (!incomingCall || !callManagerRef.current) return;
    setCallType(incomingCall.callType);
    setRemoteUserName(incomingCall.callerName);
    setCallDuration(0);

    // E2EE (iter58): the offer promised a key — resolve it BEFORE any
    // track flows. Fail-closed (same posture as the group engine): a
    // missing key aborts the accept so nobody ends up in a room they
    // cannot decrypt.
    let e2eeKey: ArrayBuffer | undefined;
    if (incomingCall.e2ee && incomingCall.chatId) {
      const key = await resolveCallKey(incomingCall.chatId, incomingCall.callId);
      if (!key) {
        toast.error(t('call.keyDecryptFailed'), t('call.keyNotDelivered'));
        // Tell the caller this attempt is off (they see «отклонён»)
        // instead of ringing into a void until timeout.
        callManagerRef.current.rejectCall(incomingCall.callId, incomingCall.callerId);
        setIncomingCall(null);
        setE2eeStatus(null);
        return;
      }
      e2eeKey = key;
    }
    setE2eeStatus(e2eeKey ? 'enabled' : 'disabled');

    try {
      await callManagerRef.current.acceptCall(
        incomingCall.callId,
        incomingCall.callerId,
        incomingCall.callerName,
        incomingCall.callType,
        e2eeKey,
      );
      setIncomingCall(null);
    } catch (err) {
      console.error('[CallContext] acceptCall failed:', err);
      const msg = err instanceof Error && err.name === 'NotAllowedError'
        ? t('call.micDenied')
        : err instanceof Error && err.name === 'NotFoundError'
          ? t('call.devicesNotFound')
          : t('call.acceptFailed');
      toast.error(t('call.errorTitle'), msg);
      setIncomingCall(null);
      setCallState('idle');
      setE2eeStatus(null);
    }
  }, [incomingCall, resolveCallKey]);

  const rejectCall = useCallback(() => {
    if (!incomingCall) return;
    // Pass callId/callerId: for a still-ringing incoming call no CallManager
    // session exists yet (it is only created in acceptCall), so rejectCall()
    // needs the explicit ids to send call_reject to the caller.
    callManagerRef.current?.rejectCall(incomingCall.callId, incomingCall.callerId);
    setIncomingCall(null);
  }, [incomingCall]);

  const endCall = useCallback(() => {
    callManagerRef.current?.endCall('ended');
    setIncomingCall(null);
    setE2eeStatus(null);
  }, []);

  const toggleMute = useCallback(() => {
    const muted = callManagerRef.current?.toggleMute() ?? false;
    setIsMuted(muted);
  }, []);

  const toggleCamera = useCallback(() => {
    const off = callManagerRef.current?.toggleCamera() ?? false;
    setIsCameraOff(off);
  }, []);

  const flipCamera = useCallback(() => {
    void callManagerRef.current?.flipCamera();
  }, []);

  return (
    <CallContext.Provider value={{
      callState,
      callType,
      remoteUserName,
      callDuration,
      incomingCall,
      localVideoRef,
      remoteVideoRef,
      isMuted,
      isCameraOff,
      e2eeStatus,
      startCall,
      acceptCall,
      rejectCall,
      endCall,
      toggleMute,
      toggleCamera,
      flipCamera,
    }}>
      {children}
    </CallContext.Provider>
  );
}

export function useCall(): CallContextType {
  const ctx = useContext(CallContext);
  if (!ctx) throw new Error('useCall must be used within CallProvider');
  return ctx;
}

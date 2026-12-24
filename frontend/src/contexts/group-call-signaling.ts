/**
 * Group-call WS signaling: incoming call_group_* events (invite ringing,
 * join/leave announcements, declines, remote ends) with the ring timeout.
 * Extracted from GroupCallContext.tsx (RULES.md §1.11).
 */

import type React from 'react';
import { useEffect } from 'react';

import { toast } from '@/components/ui/toast';
import type { MessageHandler } from '@/contexts/WebSocketContext';
import { t } from '@/i18n';
import { GROUP_CALL_RING_TIMEOUT_MS } from '@/lib/livekit/group-call-utils';
import type { GroupCallManager, GroupCallState } from '@/lib/livekit/GroupCallManager';

import type { GroupCallInvite } from './GroupCallContext';

/** Narrow an unknown WS message to its payload record. */
function payloadOf(msg: unknown): Record<string, unknown> {
  return (msg as { payload?: Record<string, unknown> })?.payload ?? {};
}

export interface GroupCallSignalingDeps {
  subscribe: (type: string, handler: MessageHandler) => () => void;
  send: (type: string, payload: unknown) => Promise<void>;
  userId: string | undefined;
  inviteRef: React.RefObject<GroupCallInvite | null>;
  currentCallRef: React.RefObject<{ callId: string; chatId: string; callerId: string } | null>;
  ringTimerRef: React.RefObject<ReturnType<typeof setTimeout> | null>;
  managerRef: React.RefObject<GroupCallManager | null>;
  stopTimers: () => void;
  reset: () => void;
  setInvite: React.Dispatch<React.SetStateAction<GroupCallInvite | null>>;
  setGroupCallState: React.Dispatch<React.SetStateAction<GroupCallState | 'ringing'>>;
}

export function useGroupCallSignaling({
  subscribe,
  send,
  userId,
  inviteRef,
  currentCallRef,
  ringTimerRef,
  managerRef,
  stopTimers,
  reset,
  setInvite,
  setGroupCallState,
}: GroupCallSignalingDeps) {
  useEffect(() => {
    const unsubStart = subscribe('call_group_start', (msg: unknown) => {
      const p = payloadOf(msg);
      if (!p?.callId || !p?.chatId) return;
      // Busy: already ringing, or already in a call. Auto-decline so the
      // initiator sees "занят" instead of ringing into silence.
      const busy = !!inviteRef.current || !!currentCallRef.current;
      if (busy) {
        void send('call_group_decline', { callId: p.callId });
        return;
      }
      setInvite({
        callId: String(p.callId),
        chatId: String(p.chatId),
        chatName: p.chatName ? String(p.chatName) : null,
        callerId: String(p.callerId ?? ''),
        callerName: String(p.callerName ?? ''),
        callType: p.callType === 'video' ? 'video' : 'audio',
        participants: Array.isArray(p.participants)
          ? (p.participants as { userId: string; username: string }[])
          : [],
      });
      setGroupCallState('ringing');
      // Ring timeout — give up quietly (the call may still be joined
      // later from the chat screen).
      stopTimers();
      ringTimerRef.current = setTimeout(() => {
        if (inviteRef.current?.callId === p.callId) {
          setInvite(null);
          setGroupCallState('idle');
        }
      }, GROUP_CALL_RING_TIMEOUT_MS);
    });

    const unsubJoin = subscribe('call_group_join', (msg: unknown) => {
      const p = payloadOf(msg);
      if (!p?.callId) return;
      const current = inviteRef.current;
      if (current && current.callId === p.callId) {
        if (p.userId === userId) {
          // Joined from another device — this ringer must stop.
          stopTimers();
          setInvite(null);
          setGroupCallState('idle');
          return;
        }
        if (!current.participants.some((x) => x.userId === p.userId)) {
          setInvite({
            ...current,
            participants: [
              ...current.participants,
              { userId: String(p.userId), username: String(p.username ?? '') },
            ],
          });
        }
      }
      // Active-call participant lists come from the SFU (LiveKit events),
      // not from these announcements.
    });

    const unsubLeave = subscribe('call_group_leave', (msg: unknown) => {
      const p = payloadOf(msg);
      const current = inviteRef.current;
      if (current && p?.callId === current.callId) {
        setInvite({
          ...current,
          participants: current.participants.filter((x) => x.userId !== p.userId),
        });
      }
    });

    const unsubDecline = subscribe('call_group_decline', (msg: unknown) => {
      // Only the initiator receives declines — surface a soft hint.
      const p = payloadOf(msg);
      if (currentCallRef.current?.callId === p?.callId) {
        toast.info(t('call.declinedBy', { name: String(p.username ?? '') }));
      }
    });

    const unsubEnd = subscribe('call_group_end', (msg: unknown) => {
      const p = payloadOf(msg);
      if (!p?.callId) return;
      const ringing = inviteRef.current?.callId === p.callId;
      const inCall = currentCallRef.current?.callId === p.callId;
      if (ringing) {
        reset();
        return;
      }
      if (inCall) {
        void managerRef.current?.leave();
        toast.info(t('call.ended'));
        reset();
      }
    });

    return () => {
      unsubStart(); unsubJoin(); unsubLeave(); unsubDecline(); unsubEnd();
    };
  }, [subscribe, reset, stopTimers, send, userId, inviteRef, currentCallRef, ringTimerRef, managerRef, setInvite, setGroupCallState]);
}

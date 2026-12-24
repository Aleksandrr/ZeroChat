/**
 * GroupCallOverlay — full-screen group call UI (LiveKit SFU).
 *
 * Shows:
 *   - Ringing: group chat name, caller, who has already joined, Join/Decline
 *   - Active: responsive grid of participant tiles (video or avatar+name,
 *     speaking highlight, mute badges), duration, controls (mute / camera /
 *     leave / end-for-everyone for the initiator)
 *
 * Tiles attach their LiveKit video track imperatively — RemoteVideoTrack
 * wants to own the <video> element via attach()/detach().
 */

import {
  Lock,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  ShieldAlert,
  User,
  Users,
  Video,
  VideoOff,
} from 'lucide-react';
import { useEffect, useRef } from 'react';

import { useGroupCall } from '@/contexts/GroupCallContext';
import { t, tPlural } from '@/i18n';
import {
  formatGroupCallDuration,
  initialsOf,
  participantGridClass,
  participantLabel,
} from '@/lib/livekit/group-call-utils';
import type { GroupCallParticipant } from '@/lib/livekit/GroupCallManager';
import { cn } from '@/lib/utils';

/** A single grid tile — attaches the LiveKit video track to a <video>. */
function ParticipantTile({
  participant,
}: {
  participant: GroupCallParticipant;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const track = participant.videoTrack;

  useEffect(() => {
    const el = videoRef.current;
    if (!el || !track) return;
    track.attach(el);
    return () => {
      try {
        track.detach(el);
      } catch {
        /* track may already be gone */
      }
    };
  }, [track]);

  return (
    <div
      className={cn(
        'relative bg-black rounded-lg overflow-hidden flex items-center justify-center',
        participant.isSpeaking && 'ring-2 ring-video-speaking',
      )}
    >
      {participant.hasVideo && track ? (
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted={participant.isLocal}
          className={cn(
            'w-full h-full object-cover',
            participant.isLocal && 'scale-x-[-1]',
          )}
        >
          <track kind="captions" label={t('call.captionsUnavailable')} />
        </video>
      ) : (
        <div className="flex flex-col items-center gap-3 py-6">
          <div
            className={cn(
              'rounded-full bg-primary/20 flex items-center justify-center',
              'w-16 h-16 lg:w-20 lg:h-20',
            )}
          >
            <span className="text-primary font-semibold text-lg">
              {initialsOf(participant.name)}
            </span>
          </div>
        </div>
      )}

      {/* Name + mute badge */}
      <div className="absolute bottom-2 left-2 right-2 flex items-center justify-between gap-2">
        <span
          className="px-2 py-0.5 rounded-md bg-black/60 text-white text-xs font-medium truncate"
        >
          {participant.isLocal ? t('call.you') : participant.name}
        </span>
        {participant.isAudioMuted && (
          <span className="shrink-0 w-6 h-6 rounded-full bg-black/60 text-video-muted flex items-center justify-center">
            <MicOff className="h-3.5 w-3.5" />
          </span>
        )}
      </div>
    </div>
  );
}

export function GroupCallOverlay() {
  const {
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
    acceptGroupCall,
    declineGroupCall,
    leaveGroupCall,
    endGroupCall,
    toggleMute,
    toggleCamera,
  } = useGroupCall();
  const isOneToOne = participants.length <= 2;

  // ==================== Ringing ====================
  if (groupCallState === 'ringing' && invite) {
    return (
      <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-background/95 backdrop-blur-md">
        <div className="flex flex-col items-center gap-5">
          <div
            className={cn(
              'rounded-full bg-primary/10 flex items-center justify-center',
              'w-24 h-24 lg:w-28 lg:h-28',
            )}
          >
            <Users className="text-primary h-12 w-12 lg:h-14 lg:w-14" aria-hidden="true" />
          </div>

          <div className="text-center">
            <p className="text-muted-foreground text-sm mb-1">
              {invite.callType === 'video' ? t('call.video') : t('call.audio')}
              <span className="text-success"> · E2EE</span>
            </p>
            <h2 className={cn('font-semibold', 'text-xl lg:text-2xl')}>
              {invite.chatName || invite.callerName}
            </h2>
            <p className="text-muted-foreground text-sm mt-1">
              {t('call.calling', { name: invite.callerName })}
              {invite.participants.length > 0 && (
                t('call.alreadyInCall', { names: participantLabel(invite.participants) })
              )}
            </p>
          </div>

          <div className="flex gap-8">
            <button onClick={declineGroupCall} className="flex flex-col items-center gap-2">
              <div
                className={cn(
                  'rounded-full bg-destructive hover:bg-destructive/90 flex items-center justify-center text-destructive-foreground transition-colors',
                  'w-16 h-16 lg:w-14 lg:h-14',
                )}
              >
                <PhoneOff className="h-7 w-7 lg:h-6 lg:w-6" aria-hidden="true" />
              </div>
              <span className="text-xs text-muted-foreground">{t('call.decline')}</span>
            </button>

            <button onClick={acceptGroupCall} className="flex flex-col items-center gap-2">
              <div
                className={cn(
                  'rounded-full bg-success hover:bg-success/90 flex items-center justify-center text-background transition-colors animate-pulse',
                  'w-16 h-16 lg:w-14 lg:h-14',
                )}
              >
                {invite.callType === 'video'
                  ? <Video className="h-7 w-7 lg:h-6 lg:w-6" aria-hidden="true" />
                  : <Phone className="h-7 w-7 lg:h-6 lg:w-6" aria-hidden="true" />}
              </div>
              <span className="text-xs text-muted-foreground">{t('call.join')}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ==================== Joining ====================
  if (groupCallState === 'joining') {
    return (
      <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black">
        <User className="text-white/40 h-16 w-16 animate-pulse" />
        <p className="text-white/70 text-sm mt-4">{t('call.connectingToGroup')}</p>
      </div>
    );
  }

  // ==================== Active ====================
  const isActive = groupCallState === 'active';
  if (!isActive) return null;

  const isVideoCall = callType === 'video';

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black">
      {/* Top bar: name + duration + participant count + E2EE badge */}
      <div className="p-4 flex items-center justify-between z-10 shrink-0">
        <div className="flex items-center gap-3">
          <div
            className={cn(
              'rounded-full bg-white/10 backdrop-blur-sm flex items-center justify-center',
              'w-10 h-10 lg:w-12 lg:h-12',
            )}
          >
            <Users className="text-white/80 h-5 w-5" />
          </div>
          <div>
            <p className="text-white font-medium text-sm">
              {callTitle || (isOneToOne ? t('call.title.call') : t('call.title.group'))}
            </p>
            <p className="text-white/60 text-xs">
              {formatGroupCallDuration(duration)} · {tPlural('dialogs.membersCount', participants.length)}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {e2eeStatus === 'enabled' && (
            <span
              data-testid="call-e2ee-badge"
              className="text-[11px] px-2 py-1 rounded-full bg-video-speaking/10 text-video-speaking flex items-center gap-1"
              title={t('call.e2eeTitle')}
            >
              <Lock className="h-3 w-3" /> E2EE
            </span>
          )}
          {e2eeStatus === 'unsupported' && (
            <span
              data-testid="call-e2ee-unsupported"
              className="text-[11px] px-2 py-1 rounded-full bg-video-warning/10 text-video-warning flex items-center gap-1"
              title={t('call.noE2eeTitle')}
            >
              <ShieldAlert className="h-3 w-3" /> {t('call.noE2ee')}
            </span>
          )}
          {isHost && !isOneToOne && (
            <span className="text-[11px] px-2 py-1 rounded-full bg-white/10 text-white/70">
              {t('call.host')}
            </span>
          )}
        </div>
      </div>

      {/* Participant grid */}
      <div
        className={cn(
          'flex-1 min-h-0 grid gap-2 p-2 auto-rows-fr',
          participantGridClass(participants.length),
        )}
      >
        {participants.map((p) => (
          <ParticipantTile key={p.identity} participant={p} />
        ))}
      </div>

      {/* Bottom controls */}
      <div className="p-6 flex items-center justify-center gap-3 z-10 shrink-0">
        <button
          onClick={toggleMute}
          className={cn(
            'rounded-full flex items-center justify-center transition-colors',
            'w-14 h-14 lg:w-12 lg:h-12',
            isMuted ? 'bg-white text-black' : 'bg-white/10 text-white hover:bg-white/20',
          )}
          title={isMuted ? t('call.micOn') : t('call.micOff')}
        >
          {isMuted ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
        </button>

        {isVideoCall && (
          <button
            onClick={toggleCamera}
            className={cn(
              'rounded-full flex items-center justify-center transition-colors',
              'w-14 h-14 lg:w-12 lg:h-12',
              isCameraOff ? 'bg-white text-black' : 'bg-white/10 text-white hover:bg-white/20',
            )}
            title={isCameraOff ? t('call.cameraOn') : t('call.cameraOff')}
          >
            {isCameraOff ? <VideoOff className="h-5 w-5" /> : <Video className="h-5 w-5" />}
          </button>
        )}

        {/* Leave (call continues for the others) — groups only */}
        {!isOneToOne && (
          <button
            onClick={leaveGroupCall}
            className={cn(
              'rounded-full bg-white/10 text-white hover:bg-white/20 flex items-center justify-center transition-colors',
              'w-14 h-14 lg:w-12 lg:h-12',
            )}
            title={t('call.leave')}
          >
            <Users className="h-5 w-5" />
          </button>
        )}

        {/* End for everyone — host only */}
        {isHost ? (
          <button
            onClick={endGroupCall}
            className={cn(
              'rounded-full bg-destructive hover:bg-destructive/90 text-destructive-foreground flex items-center justify-center transition-colors',
              'w-16 h-16 lg:w-14 lg:h-14',
            )}
            title={t('call.endForAll')}
          >
            <PhoneOff className="h-7 w-7 lg:h-6 lg:w-6" aria-hidden="true" />
          </button>
        ) : (
          <button
            onClick={leaveGroupCall}
            className={cn(
              'rounded-full bg-destructive hover:bg-destructive/90 text-destructive-foreground flex items-center justify-center transition-colors',
              'w-16 h-16 lg:w-14 lg:h-14',
            )}
            title={t('call.leave')}
          >
            <PhoneOff className="h-7 w-7 lg:h-6 lg:w-6" aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}

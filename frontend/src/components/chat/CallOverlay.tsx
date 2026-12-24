/**
 * CallOverlay — full-screen call UI (incoming + active call).
 *
 * Shows:
 *   - Incoming call: caller name, avatar, Accept/Reject buttons
 *   - Active call: local + remote video, call timer, controls (mute/camera/flip/end)
 *   - Audio call: avatar + waveform animation + controls
 */

import { Camera, Lock, Mic, MicOff, Phone, PhoneOff, ShieldAlert, User,Video, VideoOff } from 'lucide-react';

import { useCall } from '@/contexts/CallContext';
import { useIsMobile } from '@/hooks/use-mobile';
import { t } from '@/i18n';
import { cn } from '@/lib/utils';

function formatDuration(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export function CallOverlay() {
  const {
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
    acceptCall,
    rejectCall,
    endCall,
    toggleMute,
    toggleCamera,
    flipCamera,
  } = useCall();
  const isMobile = useIsMobile();

  // Don't render if no call activity
  if (callState === 'idle' && !incomingCall) return null;

  // ==================== Incoming Call ====================
  if (incomingCall) {
    return (
      <div className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-background/95 backdrop-blur-md">
        <div className="flex flex-col items-center gap-6">
          {/* Avatar */}
          <div className={cn(
            'rounded-full bg-primary/10 flex items-center justify-center',
            'w-24 h-24 lg:w-28 lg:h-28'
          )}>
            <User className="text-primary h-12 w-12 lg:h-14 lg:w-14" aria-hidden="true" />
          </div>

          {/* Caller info */}
          <div className="text-center">
            <p className="text-muted-foreground text-sm mb-1">
              {incomingCall.callType === 'video' ? t('call.video') : t('call.audio')}
            </p>
            <h2 className={cn('font-semibold', 'text-xl lg:text-2xl')}>
              {remoteUserName || incomingCall.callerName}
            </h2>
            <p className="text-muted-foreground text-sm mt-1">{t('call.incoming')}</p>
          </div>

          {/* Actions */}
          <div className="flex gap-8">
            {/* Reject */}
            <button
              onClick={rejectCall}
              className="flex flex-col items-center gap-2"
            >
              <div className={cn(
                'rounded-full bg-destructive hover:bg-destructive/90 flex items-center justify-center text-destructive-foreground transition-colors',
                'w-16 h-16 lg:w-14 lg:h-14'
              )}>
                <PhoneOff className="h-7 w-7 lg:h-6 lg:w-6" aria-hidden="true" />
              </div>
              <span className="text-xs text-muted-foreground">{t('call.decline')}</span>
            </button>

            {/* Accept */}
            <button
              onClick={acceptCall}
              className="flex flex-col items-center gap-2"
            >
              <div className={cn(
                'rounded-full bg-success hover:bg-success/90 flex items-center justify-center text-background transition-colors animate-pulse',
                'w-16 h-16 lg:w-14 lg:h-14'
              )}>
                {incomingCall.callType === 'video'
                  ? <Video className="h-7 w-7 lg:h-6 lg:w-6" aria-hidden="true" />
                  : <Phone className="h-7 w-7 lg:h-6 lg:w-6" aria-hidden="true" />}
              </div>
              <span className="text-xs text-muted-foreground">{t('call.accept')}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ==================== Active Call ====================
  const isActive = callState === 'active' || callState === 'connecting';

  if (!isActive) return null;

  const isVideoCall = callType === 'video';

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black">
      {/* Remote video (full screen for video calls) */}
      {isVideoCall && (
        // eslint-disable-next-line jsx-a11y/media-has-caption -- live call video stream; captions not applicable
        <video
          ref={remoteVideoRef}
          autoPlay
          playsInline
          className="absolute inset-0 w-full h-full object-cover"
        />
      )}

      {/* For audio calls: show avatar */}
      {!isVideoCall && (
        <div className="flex-1 flex flex-col items-center justify-center gap-6">
          <div className={cn(
            'rounded-full bg-primary/20 flex items-center justify-center animate-pulse',
            'w-32 h-32 lg:w-40 lg:h-40'
          )}>
            <User className="text-primary h-16 w-16 lg:h-20 lg:w-20" aria-hidden="true" />
          </div>
          <h2 className="text-white text-xl font-semibold">{remoteUserName}</h2>
          <p className="text-white/60 text-sm">
            {callState === 'connecting' ? t('call.connecting') : formatDuration(callDuration)}
          </p>
        </div>
      )}

      {/* Top bar: name + duration */}
      <div className="absolute top-0 left-0 right-0 p-4 flex items-center justify-between z-10">
        <div className="flex items-center gap-3">
          <div className={cn(
            'rounded-full bg-white/10 backdrop-blur-sm flex items-center justify-center',
            'w-10 h-10 lg:w-12 lg:h-12'
          )}>
            <User className="text-white/80 h-5 w-5" />
          </div>
          <div>
            <p className="text-white font-medium text-sm">{remoteUserName}</p>
            <p className="text-white/60 text-xs">
              {callState === 'connecting' ? t('call.connecting') : formatDuration(callDuration)}
            </p>
          </div>
        </div>
        {/* Media-security badge (privacy audit P1-5, iter58): 1:1 media
            rides the SFU encrypted with a per-call SFrame room key (key
            delivered through the Signal channel). Same badge semantics as
            the group overlay: green when armed, amber when degraded
            (browser without insertable streams / key not delivered). */}
        {e2eeStatus === 'enabled' && (
          <span
            data-testid="call-e2ee-badge"
            className="text-[11px] px-2 py-1 rounded-full bg-video-speaking/10 text-video-speaking flex items-center gap-1"
            title={t('call.e2eeTitle')}
          >
            <Lock className="h-3 w-3" aria-hidden="true" /> E2EE
          </span>
        )}
        {e2eeStatus !== 'enabled' && e2eeStatus != null && (
          <span
            data-testid="call-e2ee-unsupported"
            className="text-[11px] px-2 py-1 rounded-full bg-video-warning/10 text-video-warning flex items-center gap-1"
            title={e2eeStatus === 'unsupported' ? t('call.noE2eeTitle') : t('call.noE2eeP2PTitle')}
          >
            <ShieldAlert className="h-3 w-3" aria-hidden="true" /> {t('call.noE2ee')}
          </span>
        )}
      </div>

      {/* Local video (picture-in-picture) */}
      {isVideoCall && (
        <div className={cn(
          'absolute bottom-24 right-4 rounded-lg overflow-hidden border-2 border-white/20 z-10',
          'w-24 h-32 lg:w-32 lg:h-44'
        )}>
          <video
            ref={localVideoRef}
            autoPlay
            playsInline
            muted
            className="w-full h-full object-cover"
          />
        </div>
      )}

      {/* Bottom controls */}
      <div className="absolute bottom-0 left-0 right-0 p-6 flex items-center justify-center gap-4 z-10">
        {/* Mute */}
        <button
          onClick={toggleMute}
          className={cn(
            'rounded-full flex items-center justify-center transition-colors',
            'w-14 h-14 lg:w-12 lg:h-12',
            isMuted ? 'bg-white text-black' : 'bg-white/10 text-white hover:bg-white/20'
          )}
          title={isMuted ? t('call.micOn') : t('call.micOff')}
        >
          {isMuted ? <MicOff className="h-5 w-5" /> : <Mic className="h-5 w-5" />}
        </button>

        {/* Camera toggle (video calls only) */}
        {isVideoCall && (
          <button
            onClick={toggleCamera}
            className={cn(
              'rounded-full flex items-center justify-center transition-colors',
              'w-14 h-14 lg:w-12 lg:h-12',
              isCameraOff ? 'bg-white text-black' : 'bg-white/10 text-white hover:bg-white/20'
            )}
            title={isCameraOff ? t('call.cameraOn') : t('call.cameraOff')}
          >
            {isCameraOff ? <VideoOff className="h-5 w-5" /> : <Video className="h-5 w-5" />}
          </button>
        )}

        {/* Flip camera (video calls, mobile only) */}
        {isVideoCall && isMobile && (
          <button
            onClick={flipCamera}
            className="w-12 h-12 rounded-full bg-white/10 text-white hover:bg-white/20 flex items-center justify-center transition-colors"
            title={t('call.flipCamera')}
          >
            <Camera className="h-5 w-5" />
          </button>
        )}

        {/* End call */}
        <button
          onClick={endCall}
          className={cn(
            'rounded-full bg-destructive hover:bg-destructive/90 text-destructive-foreground flex items-center justify-center transition-colors',
            'w-16 h-16 lg:w-14 lg:h-14'
          )}
          title={t('call.end')}
        >
          <PhoneOff className="h-7 w-7 lg:h-6 lg:w-6" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

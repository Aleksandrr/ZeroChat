/**
 * GroupCallManager — unified LiveKit room engine (1:1 PRIVATE + GROUP
 * chats) with E2EE media via insertable streams.
 *
 * Reconstructed from the consumers (GroupCallContext / GroupCallOverlay)
 * and the CallManager 1:1 spec — the tracked final was lost in the wave-4
 * platform wipe.
 *
 * Responsibilities:
 *   - connect(url, token, callType, e2eeKey?): join the room, publish
 *     local mic (and camera for video calls), subscribe to remotes
 *   - E2EE: arm livekit-client's ExternalE2EEKeyProvider with the room
 *     key BEFORE any track flows; report support/enablement changes
 *   - toggleMute() / toggleCamera(): local track control
 *   - leave(): idempotent teardown (tracks stopped, room disconnected)
 *
 * The manager never touches the social layer (ring/join/leave events) —
 * that is GroupCallContext's job over the WS bus.
 */

// livekit-client is loaded LAZILY (RULES.md §10.2: "тяжёлое — лениво"):
// the SFU SDK must stay out of the initial chunk — it is imported on
// demand from connect(). Consumers keep importing this class statically;
// the constructor and the social layer never touch LiveKit.
import type {
  ExternalE2EEKeyProvider,
  LocalVideoTrack,
  RemoteVideoTrack,
  Room,
  RoomEvent,
  RoomOptions,
  Track,
} from 'livekit-client';

import { e2eeSupported } from './e2ee-support';

// Re-exported for the historical import path (CallManager used to import
// the probe from here; it now imports the light module directly).
export { e2eeSupported };

interface LiveKitModule {
  ExternalE2EEKeyProvider: typeof ExternalE2EEKeyProvider;
  Room: typeof Room;
  RoomEvent: typeof RoomEvent;
  Track: typeof Track;
}
let liveKitModule: Promise<LiveKitModule> | null = null;
function loadLiveKit(): Promise<LiveKitModule> {
  liveKitModule ??= import('livekit-client');
  return liveKitModule;
}

export type GroupCallState = 'idle' | 'joining' | 'active' | 'ended';
export type GroupCallType = 'audio' | 'video';

/** A participant as the UI consumes it (flattened from LiveKit events). */
export interface GroupCallParticipant {
  /** LiveKit identity — the ZeroChat userId. */
  identity: string;
  /** Display name. */
  name: string;
  isLocal: boolean;
  isSpeaking: boolean;
  hasVideo: boolean;
  isAudioMuted: boolean;
  /** Remote video track for imperative attach() (null for audio-only). */
  videoTrack: RemoteVideoTrack | null;
}

export interface GroupCallManagerOptions {
  onParticipantsChange: (participants: GroupCallParticipant[]) => void;
  onStateChange: (state: GroupCallState) => void;
  onDisconnected: (reason?: string) => void;
  onError: (error: Error) => void;
  /** null = browser lacks insertable streams (E2EE unsupported). */
  onE2EEChanged: (enabled: boolean | null) => void;
  onE2EEError: (error: Error, participantIdentity?: string) => void;
}

export class GroupCallManager {
  private readonly options: GroupCallManagerOptions;
  private room: Room | null = null;
  /** Track enum captured from the lazily loaded module (sync emit path). */
  private trackNS: LiveKitModule['Track'] | null = null;
  private localStream: MediaStream | null = null;
  private e2eeKeyProvider: ExternalE2EEKeyProvider | null = null;
  private e2eeOptions: RoomOptions['e2ee'] | null = null;
  private state: GroupCallState = 'idle';
  private muted = false;
  private cameraOff = false;
  private destroyed = false;

  constructor(options: GroupCallManagerOptions) {
    this.options = options;
  }

  get currentState(): GroupCallState {
    return this.state;
  }

  private setState(state: GroupCallState): void {
    if (this.destroyed && state !== 'ended') return;
    this.state = state;
    this.options.onStateChange(state);
  }

  /** Re-emit the flattened participant list from the room state. */
  private emitParticipants(): void {
    const room = this.room;
    const trackNS = this.trackNS;
    if (!room || !trackNS) return;

    const list: GroupCallParticipant[] = [];

    // Local participant.
    const local = room.localParticipant;
    const localVideoPub = local.getTrackPublication(trackNS.Source.Camera);
    const localAudioPub = local.getTrackPublication(trackNS.Source.Microphone);
    list.push({
      identity: local.identity,
      name: local.name || local.identity,
      isLocal: true,
      isSpeaking: local.isSpeaking,
      hasVideo: !!localVideoPub?.isSubscribed && !this.cameraOff,
      isAudioMuted: this.muted || !localAudioPub,
      videoTrack: null, // local video renders from the raw stream
    });

    // Remote participants.
    for (const participant of room.remoteParticipants.values()) {
      const videoPub = participant.getTrackPublication(trackNS.Source.Camera);
      const audioPub = participant.getTrackPublication(trackNS.Source.Microphone);
      const remoteVideo = (videoPub?.videoTrack ?? null) as RemoteVideoTrack | null;
      list.push({
        identity: participant.identity,
        name: participant.name || participant.identity,
        isLocal: false,
        isSpeaking: participant.isSpeaking,
        hasVideo: !!remoteVideo && !!videoPub?.isSubscribed,
        isAudioMuted: !audioPub || audioPub.isMuted,
        videoTrack: remoteVideo,
      });
    }

    this.options.onParticipantsChange(list);
  }

  /**
   * Join the room: arm E2EE (when a key is given and the browser supports
   * insertable streams), acquire local media, connect, publish.
   */
  async connect(
    url: string,
    token: string,
    callType: GroupCallType,
    e2eeKey?: ArrayBuffer,
  ): Promise<void> {
    if (this.room) return; // already connected
    this.setState('joining');

    // ---- Lazy LiveKit import (RULES.md §10.2) ----
    const lk = await loadLiveKit();

    // ---- E2EE arming (must precede any track publish/subscribe) ----
    if (e2eeKey) {
      if (!e2eeSupported()) {
        // Continue without E2EE — the UI warns (graceful degradation).
        this.options.onE2EEChanged(null);
      } else {
        try {
          const keyProvider = new lk.ExternalE2EEKeyProvider();
          await keyProvider.setKey(e2eeKey);
          // Frame transforms run in a dedicated worker (livekit-client
          // requirement for insertable streams).
          const worker = new Worker(
            new URL('livekit-client/e2ee-worker', import.meta.url),
            { type: 'module' },
          );
          this.e2eeKeyProvider = keyProvider;
          this.e2eeOptions = { keyProvider, worker };
          this.options.onE2EEChanged(true);
        } catch (error) {
          this.e2eeKeyProvider = null;
    this.e2eeOptions = null;
          this.options.onError(
            error instanceof Error ? error : new Error('E2EE key arming failed'),
          );
          this.options.onE2EEChanged(false);
        }
      }
    } else {
      this.options.onE2EEChanged(false);
    }

    // ---- Local media ----
    this.localStream = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: callType === 'video',
    });

    // ---- Room ----
    const room = new lk.Room({
      ...(this.e2eeOptions != null && { e2ee: this.e2eeOptions }),
      adaptiveStream: true,
      dynacast: true,
    });
    this.room = room;
    this.trackNS = lk.Track;

    this.wireRoomEvents(lk);

    try {
      await room.connect(url, token);
    } catch (error) {
      // Media must not leak after a failed join.
      this.stopLocalTracks();
      this.room = null;
      this.setState('ended');
      throw error instanceof Error ? error : new Error('Room connect failed');
    }

    // ---- Publish local tracks ----
    for (const track of this.localStream.getTracks()) {
      const source = track.kind === 'audio' ? lk.Track.Source.Microphone : lk.Track.Source.Camera;
      try {
        await room.localParticipant.publishTrack(track, { source });
      } catch (error) {
        // Publishing one track failing (e.g. audio-only room) is not fatal.
        this.options.onError(
          error instanceof Error ? error : new Error('Track publish failed'),
        );
      }
    }

    this.setState('active');
    this.emitParticipants();
  }

  private wireRoomEvents(lk: LiveKitModule): void {
    const room = this.room;
    if (!room) return;

    const refresh = (): void => this.emitParticipants();

    room
      .on(lk.RoomEvent.ParticipantConnected, refresh)
      .on(lk.RoomEvent.ParticipantDisconnected, refresh)
      .on(lk.RoomEvent.TrackSubscribed, refresh)
      .on(lk.RoomEvent.TrackUnsubscribed, refresh)
      .on(lk.RoomEvent.TrackMuted, refresh)
      .on(lk.RoomEvent.TrackUnmuted, refresh)
      .on(lk.RoomEvent.ActiveSpeakersChanged, refresh)
      .on(lk.RoomEvent.LocalTrackPublished, refresh)
      .on(lk.RoomEvent.LocalTrackUnpublished, refresh)
      .on(lk.RoomEvent.Disconnected, (reason?: unknown) => {
        this.stopLocalTracks();
        this.setState('ended');
        this.options.onDisconnected(
          reason === undefined || reason === null ? undefined : String(reason),
        );
      })
      .on(lk.RoomEvent.EncryptionError, (error: Error) => {
        // The manager cannot know which participant failed — surface raw.
        this.options.onE2EEError(error);
      });
  }

  /** Toggle the local microphone. Returns the new mute state. */
  async toggleMute(): Promise<boolean> {
    this.muted = !this.muted;
    const room = this.room;
    if (room) {
      try {
        await room.localParticipant.setMicrophoneEnabled(!this.muted);
      } catch {
        // Fallback: raw track toggle (unpublished or unsupported path).
        for (const track of this.localStream?.getAudioTracks() ?? []) {
          track.enabled = !this.muted;
        }
      }
    } else {
      for (const track of this.localStream?.getAudioTracks() ?? []) {
        track.enabled = !this.muted;
      }
    }
    this.emitParticipants();
    return this.muted;
  }

  /** Toggle the local camera. Returns the new camera-off state. */
  async toggleCamera(): Promise<boolean> {
    this.cameraOff = !this.cameraOff;
    const room = this.room;
    if (room && this.localStream?.getVideoTracks().length) {
      try {
        await room.localParticipant.setCameraEnabled(!this.cameraOff);
      } catch {
        for (const track of this.localStream.getVideoTracks()) {
          track.enabled = !this.cameraOff;
        }
      }
    } else {
      for (const track of this.localStream?.getVideoTracks() ?? []) {
        track.enabled = !this.cameraOff;
      }
    }
    this.emitParticipants();
    return this.cameraOff;
  }

  private stopLocalTracks(): void {
    for (const track of this.localStream?.getTracks() ?? []) {
      try {
        track.stop();
      } catch {
        /* already stopped */
      }
    }
    this.localStream = null;
  }

  /** Leave the room and release everything. Idempotent. */
  async leave(): Promise<void> {
    this.destroyed = true;
    this.stopLocalTracks();
    const room = this.room;
    this.room = null;
    this.e2eeKeyProvider = null;
    this.e2eeOptions = null;
    if (room) {
      try {
        void Promise.resolve(room.disconnect()).catch(() => undefined);
      } catch {
        /* already closed */
      }
    }
    this.setState('ended');
    this.options.onParticipantsChange([]);
  }
}

// Re-export for the UI layer (tile attach + manager typing helpers).
export type { LocalVideoTrack,RemoteVideoTrack };
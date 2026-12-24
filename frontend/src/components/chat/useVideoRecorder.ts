/**
 * Video recording for the message input: rectangular video messages and
 * round «кружки» (videonote), live preview, camera flip (blocked while
 * recording — F6 fix) and the recorded-file handoff.
 * Extracted from MessageInput.tsx (RULES.md §1.11).
 */

import { useCallback, useRef, useState } from 'react';

import { t } from '@/i18n';
import { toast } from '@/stores/toast-store';

export interface UseVideoRecorderParams {
  onRecorded: (file: File, kind: 'video' | 'videonote') => void;
}

export function useVideoRecorder({ onRecorded }: UseVideoRecorderParams) {
  const [isVideoRecording, setIsVideoRecording] = useState(false);
  const [videoRecordingTime, setVideoRecordingTime] = useState(0);
  // Which flavor is being recorded: rectangular video message or round
  // «кружок» (drives the live-preview shape and the filename prefix).
  const [videoKind, setVideoKind] = useState<'video' | 'videonote'>('video');
  const [facingMode, setFacingMode] = useState<'user' | 'environment'>('user');
  const videoRecorderRef = useRef<MediaRecorder | null>(null);
  const videoIntervalRef = useRef<number | null>(null);
  const videoStreamRef = useRef<MediaStream | null>(null);
  const videoPreviewRef = useRef<HTMLVideoElement | null>(null);

  // ===== Video Recording =====
  // kind: 'video' — rectangular video message; 'videonote' — round
  // «кружок» (square capture, front camera, videonote-<ts> filename —
  // the canonical wire prefix descendants render as a round bubble).
  const startVideoRecordingImpl = useCallback(async (kind: 'video' | 'videonote') => {
    if (isVideoRecording) return;
    setVideoKind(kind);
    try {
      const videoConstraints: MediaTrackConstraints = kind === 'videonote'
        // Square, front-facing — safe for the round crop.
        ? { facingMode: 'user', width: { ideal: 480 }, height: { ideal: 480 } }
        : { facingMode, width: { ideal: 640 }, height: { ideal: 480 } };
      const stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
        audio: { echoCancellation: true, noiseSuppression: true },
      });
      videoStreamRef.current = stream;

      // Show live preview
      if (videoPreviewRef.current) {
        videoPreviewRef.current.srcObject = stream;
        void videoPreviewRef.current.play();
      }

      // Determine supported MIME type
      const possibleTypes = [
        'video/webm;codecs=vp9,opus',
        'video/webm;codecs=vp8,opus',
        'video/webm',
        'video/mp4',
      ];
      let selectedMimeType = 'video/webm';
      for (const type of possibleTypes) {
        if (MediaRecorder.isTypeSupported(type)) { selectedMimeType = type; break; }
      }

      const recorder = new MediaRecorder(stream, { mimeType: selectedMimeType });
      videoRecorderRef.current = recorder;
      const chunks: Blob[] = [];
      recorder.ondataavailable = (e) => { if (e.data?.size > 0) chunks.push(e.data); };
      recorder.onstop = () => {
        const blob = new Blob(chunks, { type: selectedMimeType });
        const extension = selectedMimeType.includes('mp4') ? 'mp4' : 'webm';
        // Wire contract (review #27 F-D): `videonote-` = round bubble,
        // `video-` = compact rectangular video message.
        const fileName = `${kind}-${Date.now()}.${extension}`;
        const file = new File([blob], fileName, { type: selectedMimeType, lastModified: Date.now() });
        onRecorded(file, kind);
        stream.getTracks().forEach(t => t.stop());
        videoStreamRef.current = null;
      };
      recorder.onerror = () => {
        toast.error(t('attachments.recording.videoError'), t('attachments.recording.videoErrorDesc'));
      };

      recorder.start();
      setIsVideoRecording(true);
      setVideoRecordingTime(0);
      videoIntervalRef.current = window.setInterval(() => {
        setVideoRecordingTime(prev => {
          // U2: Auto-stop video at 60 seconds (was 30 — too short for typical
          // video messages; voice is 5 min, video 60s matches Telegram).
          if (prev >= 60) { // Auto-stop at 60 seconds
            stopVideoRecording();
            return 0;
          }
          return prev + 1;
        });
      }, 1000);
    } catch (error) {
      const errName = error instanceof Error ? error.name : '';
      if (errName === 'NotAllowedError') {
        toast.error(t('attachments.recording.cameraError'), t('attachments.recording.videoStartDenied'));
      } else if (errName === 'NotFoundError') {
        toast.error(t('attachments.recording.cameraError'), t('attachments.recording.videoStartNoCamera'));
      } else {
        const detail = error instanceof Error && error.message
          ? error.message
          : t('attachments.recording.unknownError');
        toast.error(t('attachments.recording.cameraError'), t('attachments.recording.videoStartFailed', { message: detail }));
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isVideoRecording, facingMode]);

  const startVideoRecording = useCallback(() => startVideoRecordingImpl('video'), [startVideoRecordingImpl]);
  const startVideoNoteRecording = useCallback(() => startVideoRecordingImpl('videonote'), [startVideoRecordingImpl]);

  const flipCamera = useCallback(() => {
    // F6 fix: flipping the camera mid-recording would stop the
    // current video track and start a new stream, but the
    // MediaRecorder keeps writing the OLD track's data (it cannot
    // re-bind its source). The result is a corrupted recording
    // (frozen frame or garbage) plus a confusing UX where the
    // preview flips but the saved video doesn't.
    //
    // Block the action while recording and tell the user to stop
    // and re-record. This matches the spec'd minimal fix.
    if (isVideoRecording) {
      toast.warning(
        t('attachments.recording.flipBlocked'),
        t('attachments.recording.flipBlockedDesc'),
      );
      return;
    }

    setFacingMode(prev => prev === 'user' ? 'environment' : 'user');
    // If we have a preview stream (not recording), restart it with
    // the new facingMode so the preview updates immediately.
    if (videoStreamRef.current) {
      // Stop current stream
      videoStreamRef.current.getTracks().forEach(t => t.stop());
      // Start new stream with updated facing mode (will be picked up by next render)
      void (async () => {
        try {
          const newStream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: facingMode === 'user' ? 'environment' : 'user', width: { ideal: 640 }, height: { ideal: 480 } },
            audio: { echoCancellation: true, noiseSuppression: true },
          });
          videoStreamRef.current = newStream;
          if (videoPreviewRef.current) {
            videoPreviewRef.current.srcObject = newStream;
            void videoPreviewRef.current.play();
          }
        } catch (e) {
          console.error('Failed to flip camera:', e);
        }
      })();
    }
  }, [isVideoRecording, facingMode]);

  const stopVideoRecording = useCallback(() => {
    if (videoRecorderRef.current && videoRecorderRef.current.state !== 'inactive') {
      videoRecorderRef.current.stop();
    }
    if (videoIntervalRef.current) { clearInterval(videoIntervalRef.current); videoIntervalRef.current = null; }
    setIsVideoRecording(false);
    setVideoRecordingTime(0);
  }, []);

  const cancelVideoRecording = useCallback(() => {
    if (videoRecorderRef.current && videoRecorderRef.current.state !== 'inactive') {
      videoRecorderRef.current.onstop = () => {
        if (videoStreamRef.current) videoStreamRef.current.getTracks().forEach(t => t.stop());
        videoStreamRef.current = null;
      };
      videoRecorderRef.current.stop();
    }
    if (videoIntervalRef.current) { clearInterval(videoIntervalRef.current); videoIntervalRef.current = null; }
    setIsVideoRecording(false);
    setVideoRecordingTime(0);
  }, []);

  // Send quick files (auto-detected mode)

  return {
    isVideoRecording,
    videoRecordingTime,
    videoKind,
    facingMode,
    videoPreviewRef,
    startVideoRecording,
    startVideoNoteRecording,
    stopVideoRecording,
    cancelVideoRecording,
    flipCamera,
  };
}

/**
 * Voice recording for the message input: MediaRecorder lifecycle, timer,
 * HTTPS/microphone permission errors and the recorded voice file handoff.
 * Extracted from MessageInput.tsx (RULES.md §1.11).
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import { t } from '@/i18n';
import { toast } from '@/stores/toast-store';

export interface UseVoiceRecorderParams {
  onRecorded: (file: File) => void;
}

export function useVoiceRecorder({ onRecorded }: UseVoiceRecorderParams) {
  const [isRecording, setIsRecording] = useState(false);
  const [recordingTime, setRecordingTime] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const recordingIntervalRef = useRef<number | null>(null);
  // Keep the latest callback reachable from the MediaRecorder onstop
  // closure without re-creating startRecording on every parent render.
  const onRecordedRef = useRef(onRecorded);
  useEffect(() => {
    onRecordedRef.current = onRecorded;
  }, [onRecorded]);

  const stopRecording = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      mediaRecorderRef.current.stop();
    }
    if (recordingIntervalRef.current) {
      clearInterval(recordingIntervalRef.current);
      recordingIntervalRef.current = null;
    }
    setIsRecording(false);
    setRecordingTime(0);
  }, []);

  const startRecording = useCallback(async (): Promise<boolean> => {
    // Check if we're on HTTPS (required for getUserMedia on mobile)
    if (typeof window !== 'undefined' && !window.location.origin.includes('https') &&
        window.location.hostname !== 'localhost' && window.location.hostname !== '127.0.0.1') {
      toast.error(
        t('attachments.recording.httpsRequired'),
        t('attachments.recording.httpsRequiredDesc')
      );
      return false;
    }

    // Check if getUserMedia is supported
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      toast.error(
        t('attachments.recording.unsupported'),
        t('attachments.recording.unsupportedDesc')
      );
      return false;
    }

    try {
      // Request microphone permission
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          sampleRate: 44100
        }
      });

      // Determine supported MIME type
      const possibleTypes = [
        'audio/webm;codecs=opus',
        'audio/webm',
        'audio/ogg;codecs=opus',
        'audio/mp4',
        'audio/mpeg'
      ];
      
      let selectedMimeType = 'audio/webm';
      for (const type of possibleTypes) {
        if (MediaRecorder.isTypeSupported(type)) {
          selectedMimeType = type;
          break;
        }
      }

      const mediaRecorder = new MediaRecorder(stream, {
        mimeType: selectedMimeType
      });
      mediaRecorderRef.current = mediaRecorder;
      
      const chunks: Blob[] = [];
      mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) {
          chunks.push(e.data);
        }
      };
      
      mediaRecorder.onstop = () => {
        const blob = new Blob(chunks, { type: selectedMimeType });
        // Create file from blob with proper extension
        const extension = selectedMimeType.includes('mp4') ? 'm4a' :
                         selectedMimeType.includes('mpeg') ? 'mp3' :
                         selectedMimeType.includes('ogg') ? 'ogg' : 'webm';
        const fileName = `voice-${Date.now()}.${extension}`;
        // Create a proper File object (not a Blob cast to File).
        // File has lastModified, webkitRelativePath, and instanceof File
        // checks that downstream code relies on.
        const file = new File([blob], fileName, {
          type: selectedMimeType,
          lastModified: Date.now(),
        });
        // Set mode to 'audio' for proper processing and to bypass mode selection
        onRecordedRef.current(file);
        // Stop all tracks to release microphone
        stream.getTracks().forEach(track => track.stop());
      };
      
      mediaRecorder.onerror = (event) => {
        console.error('MediaRecorder error:', event);
        toast.error(
          t('attachments.recording.voiceError'),
          t('attachments.recording.voiceErrorDesc')
        );
        setIsRecording(false);
        if (recordingIntervalRef.current) {
          clearInterval(recordingIntervalRef.current);
          recordingIntervalRef.current = null;
        }
        stream.getTracks().forEach(track => track.stop());
      };
      
      mediaRecorder.start();
      setIsRecording(true);
      setRecordingTime(0);
      
      recordingIntervalRef.current = window.setInterval(() => {
        setRecordingTime(prev => {
          // Auto-stop at 5 minutes to prevent excessively long recordings
          if (prev >= 300) {
            stopRecording();
            return 0;
          }
          return prev + 1;
        });
      }, 1000);
      
      return true;
    } catch (error) {
      console.error('Failed to start recording:', error);
      
      const errName = error instanceof Error ? error.name : '';
      let errorMessage: string;
      if (errName === 'NotAllowedError') {
        errorMessage = t('attachments.recording.voiceStartDenied');
      } else if (errName === 'NotFoundError') {
        errorMessage = t('attachments.recording.voiceStartNoMic');
      } else if (errName === 'NotReadableError') {
        errorMessage = t('attachments.recording.voiceStartBusy');
      } else {
        const detail = error instanceof Error && error.message
          ? error.message
          : t('attachments.recording.unknownError');
        errorMessage = t('attachments.recording.voiceStartFailed', { message: detail });
      }
      
      toast.error(t('attachments.recording.micError'), errorMessage);
      return false;
    }
  }, [stopRecording]);

  // Cancel recording — stops the recorder but discards the audio
  // (prevents FileSendDialog from opening).
  const cancelRecording = useCallback(() => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      // Replace onstop handler to discard the blob
      mediaRecorderRef.current.onstop = () => {
        // Discard — do nothing with the recorded data
        if (mediaRecorderRef.current?.stream) {
          mediaRecorderRef.current.stream.getTracks().forEach(track => track.stop());
        }
      };
      mediaRecorderRef.current.stop();
    }
    if (recordingIntervalRef.current) {
      clearInterval(recordingIntervalRef.current);
      recordingIntervalRef.current = null;
    }
    setIsRecording(false);
    setRecordingTime(0);
  }, []);

  const formatRecordingTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };


  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (recordingIntervalRef.current) {
        clearInterval(recordingIntervalRef.current);
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop();
      }
    };
  }, []);

  return {
    isRecording,
    recordingTime,
    startRecording,
    stopRecording,
    cancelRecording,
    formatRecordingTime,
  };
}

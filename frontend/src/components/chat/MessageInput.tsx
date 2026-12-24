import { zodResolver } from '@hookform/resolvers/zod';
import { Loader2, Send } from 'lucide-react';
import type React from 'react';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';

import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { useChat, useWebSocketContext } from '@/contexts';
import { useAuth } from '@/contexts/AuthContext';
import { useFileUpload } from '@/hooks/useFileUpload';
import { t } from '@/i18n';
import { useBroadcastAction } from '@/lib/broadcast';
import { type SendMode } from '@/lib/media';
import { type MessageInput as MessageInputType, messageSchema } from '@/lib/validation';
import { useDraftStore } from '@/stores';

import { FileSendDialog } from './FileSendDialog';
import { MediaRecordButton } from './MediaRecordButton';
import {
  AttachmentMenuButton,
  EmojiPickerButton,
  QuickFilesPreview,
  ReplyQuote,
  VideoRecordingPreview,
  VoiceRecordingPreview,
} from './message-input-sections';
import { ScheduleSendDialog } from './ScheduleSendDialog';
import { useUpdateChatLastMessage } from './use-update-chat-last-message';
import { useMessageDraft } from './useMessageDraft';
import { useScheduleSend } from './useScheduleSend';
import { useVideoRecorder } from './useVideoRecorder';
import { useVoiceRecorder } from './useVoiceRecorder';

interface MessageInputProps {
  chatId: string;
  chatType?: string | undefined;
  recipientId?: string | undefined;
  disabled?: boolean | undefined;
}

export const MessageInput = forwardRef(function MessageInput(
  { chatId, chatType, recipientId, disabled }: MessageInputProps,
  ref: React.ForwardedRef<{
    openFileDialog: (files: File[], mode: SendMode) => void;
  }>
) {
  useImperativeHandle(ref, () => ({
    openFileDialog(files: File[], mode: SendMode) {
      setSelectedFiles(files);
      setSelectedMode(mode);
      setFileDialogOpen(true);
    },
  }));

   const { sendMessage, sendFavoritesMessage } = useChat();
   const { isConnected: wsConnected, sendTyping } = useWebSocketContext();
   const { user } = useAuth();

    // File upload dialog state
    const [fileDialogOpen, setFileDialogOpen] = useState(false);
    const [selectedMode, setSelectedMode] = useState<SendMode>('file');
    const [selectedFiles, setSelectedFiles] = useState<File[]>([]);
    const fileInputRef = useRef<HTMLInputElement>(null);

     // Reply state
     const [replyTo, setReplyTo] = useState<{ messageId: string; chatId: string; senderName: string; content: string; originalSenderId?: string | undefined; quotedText?: string | undefined } | null>(null);



    // Unified media mode: 'voice' | 'video' | 'videonote' (кружок)
    const [mediaMode, setMediaMode] = useState<'voice' | 'video' | 'videonote'>('voice');

  const updateChatLastMessage = useUpdateChatLastMessage();


  // Voice + video recording (MediaRecorder lifecycles live in hooks)
  const {
    isRecording,
    recordingTime,
    startRecording,
    stopRecording,
    cancelRecording,
    formatRecordingTime,
  } = useVoiceRecorder({
    onRecorded: (file: File) => {
      setSelectedMode('audio');
      setSelectedFiles([file]);
      setFileDialogOpen(true);
    },
  });
  const {
    isVideoRecording,
    videoRecordingTime,
    videoKind,
    videoPreviewRef,
    startVideoRecording,
    startVideoNoteRecording,
    stopVideoRecording,
    cancelVideoRecording,
    flipCamera,
  } = useVideoRecorder({
    onRecorded: (file: File) => {
      setSelectedMode('video');
      setSelectedFiles([file]);
      setFileDialogOpen(true);
    },
  });

  const {
    files: quickFiles,
    removeFile: removeQuickFile,
    clearFiles: clearQuickFiles,
    processing: quickProcessing,
    sendFiles: sendQuickFiles,
    cancel: cancelQuickUpload,
    isUploading: isQuickUploading,
  } = useFileUpload({
    chatId,
    chatType: chatType as 'private' | 'group' | 'favorites' | undefined,
    recipientId,
    onSuccess: () => {
      clearQuickFiles();
    },
    onMessageSent: (message) => updateChatLastMessage(chatId, message),
  });

  // Cross-tab broadcast for typing sync
  const { broadcastTypingStart, broadcastTypingStop } = useBroadcastAction();

    // Use draft store for message persistence
    const { getDraft, setDraft, clearDraft } = useDraftStore();

    const textareaElementRef = useRef<HTMLTextAreaElement | null>(null);
    const containerRef = useRef<HTMLDivElement>(null);

  // Form setup with React Hook Form
  // (MUST be declared before the useEffects below that reference `reset`
  //  in their dependency arrays — otherwise we hit a TDZ ReferenceError at
  //  render time. The previous ordering crashed the whole chat view with
  //  "Cannot access 'reset' before initialization".)
  const {
    register,
    handleSubmit,
    watch,
    setValue,
    reset,
    formState: { isSubmitting },
  } = useForm<MessageInputType>({
    resolver: zodResolver(messageSchema),
    defaultValues: {
      content: getDraft(chatId),
    },
  });

  const message = watch('content');

  const {
    onSubmit,
    handleChange,
    handleKeyDown,
    handleBlur,
    handleTextareaResize,
  } = useMessageDraft({
    chatId,
    chatType,
    user,
    replyTo,
    setReplyTo,
    sendTyping,
    broadcastTypingStart,
    broadcastTypingStop,
    message,
    setValue,
    reset,
    clearDraft,
    setDraft,
    isSubmitting,
    sendMessage,
    sendFavoritesMessage,
    handleSubmit,
    textareaElementRef,
  });

  // Scheduled (delayed) messages: dialog state + ПКМ/long-press entry on
  // the send button + the encrypt-once confirm flow (owner directive
  // 2026-09-21).
  const {
    canSchedule,
    scheduleOpen,
    setScheduleOpen,
    scheduleEntryHandlers,
    handleScheduleConfirm,
  } = useScheduleSend({
    chatId,
    chatType,
    disabled,
    message,
    replyTo,
    reset,
    clearDraft,
    setReplyTo,
  });

    
     // Handle reply-to-message event from MessageBubble
     useEffect(() => {
       const handler = (evt: CustomEvent<{ messageId: string; chatId: string; senderName: string; content: string; originalSenderId?: string; quotedText?: string }>) => {
         // Only set reply if it's for the current chat
         if (evt.detail.chatId === chatId) {
           setReplyTo({
             messageId: evt.detail.messageId,
             chatId: evt.detail.chatId,
             senderName: evt.detail.senderName,
             content: evt.detail.content,
             originalSenderId: evt.detail.originalSenderId,
             quotedText: evt.detail.quotedText,
           });
         }
       };
       
       window.addEventListener('zerochat:reply-to-message', handler as EventListener);
       return () => window.removeEventListener('zerochat:reply-to-message', handler as EventListener);
     }, [chatId]);
    
    // Clear reply and load draft when chat changes
    useEffect(() => {
      setReplyTo(null);
      // Reset form with the new chat's saved draft
      reset({ content: getDraft(chatId) });
    }, [chatId, reset, getDraft]);

  // Register the textarea
  const { ref: textareaRef, ...textareaProps } = register('content');

  // Handle typing indicator with cross-tab sync
   const handleSendQuickFiles = useCallback(async () => {
     if (quickFiles.length === 0) return;
     
     // Auto-detect mode based on first file
     const firstFile = quickFiles[0]?.file;
     if (!firstFile) return;
     
     let mode: 'photo' | 'video' | 'audio' | 'file' = 'file';
     if (firstFile.type.startsWith('image/')) mode = 'photo';
     else if (firstFile.type.startsWith('video/')) mode = 'video';
     else if (firstFile.type.startsWith('audio/')) mode = 'audio';
     
     await sendQuickFiles(mode);
   }, [quickFiles, sendQuickFiles]);

   // Clear selected files when dialog closes
   const handleFileDialogOpenChange = useCallback((open: boolean) => {
     if (!open) {
       setSelectedFiles([]);
       setSelectedMode('file');
     }
     setFileDialogOpen(open);
   }, []);

   // Handle file selection from popover menu
   const handleFileSelect = useCallback((mode: SendMode, accept: string) => {
     setSelectedMode(mode);
     // Trigger hidden file input
     if (fileInputRef.current) {
       fileInputRef.current.accept = accept;
       fileInputRef.current.click();
     }
   }, []);

   // Handle file input change
   const handleFileInputChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
     const files = e.target.files;
     if (!files || files.length === 0) return;
     
     // Convert FileList to Array and store
     const fileArray = Array.from(files);
     setSelectedFiles(fileArray);
     setFileDialogOpen(true);
     
     // Reset input value to allow selecting the same file again
     if (fileInputRef.current) {
       fileInputRef.current.value = '';
     }
   }, []);

  // Connection status indicator
  const isConnected = wsConnected;

  return (
    <div 
      ref={containerRef}
      className="border-t p-3 bg-background/95 backdrop-blur supports-[backdrop-filter]:bg-background/60 relative"
    >
      {/* Quick file attachments preview */}
      <QuickFilesPreview
        files={quickFiles}
        onSend={handleSendQuickFiles}
        onRemove={removeQuickFile}
        onCancel={cancelQuickUpload}
        isUploading={isQuickUploading}
        isProcessing={quickProcessing}
      />

      {/* Reply quote */}
      {replyTo && (
        <ReplyQuote replyTo={replyTo} onCancel={() => setReplyTo(null)} />
      )}

      <form onSubmit={handleSubmit(onSubmit)} className="flex items-end gap-2">
        {/* Attachment button */}
        <AttachmentMenuButton
          disabled={disabled || isSubmitting || isQuickUploading || isRecording || isVideoRecording}
          onSelect={handleFileSelect}
        />

        {/* Textarea, Voice recording timer, or Video recording preview */}
        {isVideoRecording ? (
          <VideoRecordingPreview
            kind={videoKind}
            videoPreviewRef={videoPreviewRef}
            recordingTime={videoRecordingTime}
            formatRecordingTime={formatRecordingTime}
          />
        ) : isRecording ? (
          <VoiceRecordingPreview
            recordingTime={recordingTime}
            formatRecordingTime={formatRecordingTime}
          />
        ) : (
          <Textarea
            {...textareaProps}
            ref={(el) => {
              textareaRef(el);
              textareaElementRef.current = el;
            }}
            onChange={(e) => {
              void textareaProps.onChange(e);
              handleChange(e);
              handleTextareaResize();
            }}
            onKeyDown={handleKeyDown}
            onBlur={handleBlur}
            onFocus={handleTextareaResize}
            placeholder={isConnected ? t('composer.placeholder') : t('composer.placeholderOffline')}
            aria-label={t('composer.placeholder')}
            className="field-sizing-content min-h-12 resize-none rounded-2xl border-muted bg-muted/30 px-4 py-3 transition-[color,box-shadow,background-color] focus:bg-background focus-visible:border-ring max-h-30 lg:max-h-37.5"
            disabled={disabled || isSubmitting || isQuickUploading || isRecording || isVideoRecording}
          />
        )}

        {/* Emoji button */}
        <EmojiPickerButton
          disabled={disabled || isSubmitting || isQuickUploading || isRecording || isVideoRecording}
          onPick={(emoji) => setValue('content', (message || '') + emoji)}
        />

        {/* Send button or MediaRecordButton (Telegram-style gestures) */}
        {message?.trim() ? (
          <Button
            type="submit"
            size="icon"
            aria-label={t('composer.send')}
            className="shrink-0 rounded-full bg-primary text-primary-foreground hover:bg-primary/90 h-11 w-11 lg:h-10 lg:w-10"
            disabled={disabled || isSubmitting || isQuickUploading || isRecording || isVideoRecording}
            {...scheduleEntryHandlers}
          >
            {isSubmitting ? (
              <Loader2 className="h-6 w-6 lg:h-5 lg:w-5 animate-spin" aria-hidden="true" />
            ) : (
              <Send className="h-6 w-6 lg:h-5 lg:w-5" aria-hidden="true" />
            )}
          </Button>
        ) : (
          <MediaRecordButton
            mode={mediaMode}
            onToggleMode={() => setMediaMode(prev => prev === 'voice' ? 'video' : prev === 'video' ? 'videonote' : 'voice')}
            onStartRecording={() => {
              if (mediaMode === 'voice') void startRecording();
              else if (mediaMode === 'videonote') void startVideoNoteRecording();
              else void startVideoRecording();
            }}
            onStopAndSend={() => {
              if (isVideoRecording) stopVideoRecording();
              else stopRecording();
            }}
            onCancel={() => {
              if (isVideoRecording) cancelVideoRecording();
              else cancelRecording();
            }}
            recordingTime={isVideoRecording ? videoRecordingTime : recordingTime}
            isRecording={isRecording}
            isVideoRecording={isVideoRecording}
            onFlipCamera={mediaMode === 'video' ? flipCamera : undefined}
            disabled={disabled || isSubmitting || isQuickUploading}
          />
        )}
      </form>

       {/* Connection status */}
       {!isConnected && (
         <div className="text-xs text-destructive mt-1 text-center" role="status">
           {t('composer.offlineNotice')}
         </div>
       )}

       {/* Hidden file input */}
       <input
         ref={fileInputRef}
         type="file"
         multiple
         className="hidden"
         onChange={handleFileInputChange}
       />

       {/* File Send Dialog */}
       <FileSendDialog
         chatId={chatId}
         chatType={chatType as 'private' | 'group' | 'favorites' | undefined}
         recipientId={recipientId}
         open={fileDialogOpen}
         onOpenChange={handleFileDialogOpenChange}
         initialMode={selectedMode}
         initialFiles={selectedFiles}
         onSuccess={() => {
           window.dispatchEvent(new CustomEvent('zerochat:message-sent'));
         }}
       />

       {/* Scheduled send dialog (отложенные сообщения) */}
       {canSchedule && (
         <ScheduleSendDialog
           open={scheduleOpen}
           onOpenChange={setScheduleOpen}
           content={(message ?? '').trim()}
           onConfirm={handleScheduleConfirm}
         />
       )}
    </div>
  );
});

/**
 * Scheduled-message send flow (feature: delayed messages, owner directive
 * 2026-09-21): encrypt ONCE with the normal E2EE path (double ratchet /
 * sender key), hand the ciphertext envelope + sendAt to the server via the
 * command bus, keep a local 'scheduled' copy. Mirrors chat-send-message.ts
 * (RULES.md §1.11) but never touches the live WS message path.
 *
 * The E2EE answer to "что там с расчётом будет": the ratchet state used at
 * schedule time stays valid — recipients buffer out-of-order message keys
 * (skipped-message-keys), so a message encrypted now and delivered later
 * decrypts normally even if the conversation advanced in between.
 */

import type { QueryClient } from '@tanstack/react-query';

import { toast } from '@/components/ui/toast';
import type { SignalContextType } from '@/contexts/SignalContext';
import { t } from '@/i18n';
import type { CommandBus } from '@/lib/command-bus';
import { storeMessage } from '@/lib/messages/db';
import { getCurrentDeviceId } from '@/lib/signal';
import { uint8ArrayToBase64 } from '@/lib/utils/buffer';
import { uuid } from '@/lib/utils/uuid';
import { queryKeys } from '@/queries/keys';
import { chatService } from '@/services/chat';
import { scheduleLocalStatusFlip } from '@/services/scheduled-messages';
import type { Chat, User } from '@/types';
import type { MessageSchedulePayload } from '@/types/commands';

export interface ScheduleMessageDeps {
  user: User;
  commandBus: CommandBus | null;
  signal: SignalContextType;
  ensureSession: (targetUserId: string, deviceId: number) => Promise<void>;
  queryClient: QueryClient;
}

export interface ScheduleMessageResult {
  messageId: string;
  sendAt: number;
}

export async function scheduleChatMessage(
  content: string,
  chat: Chat,
  sendAt: number,
  replyTo: string | undefined,
  metadata: Record<string, unknown> | undefined,
  deps: ScheduleMessageDeps,
): Promise<ScheduleMessageResult> {
  const { user, commandBus, signal, ensureSession } = deps;
  if (!user) throw new Error(t('scheduled.notAuthenticated'));
  if (chat.isVirtual) throw new Error(t('scheduled.virtualChatUnsupported'));
  if (!commandBus) throw new Error(t('scheduled.busUnavailable'));

  const currentDeviceId = getCurrentDeviceId();
  const messageId = uuid();
  const enrichedMetadata = { ...(metadata ?? {}), scheduledAt: sendAt };

  let payload: MessageSchedulePayload;

  if (chat.type === 'group') {
    // GROUP: sender key ciphertext + SKDM, exactly like a live send.
    const skdm = await signal.initializeSenderKey(chat.id);
    const encrypted = await signal.encryptGroupMessage(chat.id, content);
    payload = {
      chatId: chat.id,
      messageId,
      kind: 'group',
      sendAt,
      content: uint8ArrayToBase64(encrypted.body),
      senderKeyDistribution: uint8ArrayToBase64(skdm),
      ...(replyTo !== undefined && { replyTo }),
      metadata: enrichedMetadata,
    };
  } else {
    // PRIVATE: per-device double-ratchet copies for the recipient and the
    // author's other devices (self-delivery at sendAt).
    const recipient = chat.participants.find((p) => p.id !== user.id) || chat.participants[0];
    if (!recipient) throw new Error(t('scheduled.recipientNotFound'));

    const recipientDevices = await chatService.getRecipientDevices(recipient.id);
    if (recipientDevices.length === 0) {
      throw new Error(t('scheduled.recipientNoDevices'));
    }
    const senderDevices = await chatService.getRecipientDevices(user.id);
    const otherSenderDevices = senderDevices.filter((d) => d.deviceId !== currentDeviceId);

    for (const device of recipientDevices) {
      await ensureSession(recipient.id, device.deviceId);
    }
    for (const device of otherSenderDevices) {
      await ensureSession(user.id, device.deviceId);
    }

    const recipientMessages: MessageSchedulePayload['recipientMessages'] = [];
    for (const device of recipientDevices) {
      const encrypted = await signal.encrypt(recipient.id, device.deviceId, content);
      recipientMessages.push({
        deviceId: device.deviceId,
        content: uint8ArrayToBase64(encrypted.body),
        messageType: encrypted.type,
      });
    }

    let senderMessages: MessageSchedulePayload['senderMessages'];
    if (otherSenderDevices.length > 0) {
      senderMessages = [];
      for (const device of otherSenderDevices) {
        const encrypted = await signal.encrypt(user.id, device.deviceId, content);
        senderMessages.push({
          deviceId: device.deviceId,
          content: uint8ArrayToBase64(encrypted.body),
          messageType: encrypted.type,
        });
      }
    }

    payload = {
      chatId: chat.id,
      messageId,
      kind: 'private',
      sendAt,
      recipientId: recipient.id,
      recipientMessages,
      ...(senderMessages !== undefined && { senderMessages }),
      ...(replyTo !== undefined && { replyTo }),
      metadata: enrichedMetadata,
    };
  }

  try {
    // Ack resolves when the server has stored the transit row.
    await commandBus.sendCommand('message.schedule', payload as unknown as Record<string, unknown>);
  } catch (error) {
    // The command bus validates the payload with the same zod contract as
    // the server; surface the message and drop the local copy plans.
    console.error('[scheduleChatMessage] message.schedule failed:', error);
    toast.error(t('scheduled.scheduleFailed'), (error as Error).message);
    throw error;
  }

  // Local 'scheduled' copy on the scheduling device. The status flips to
  // 'sent' via scheduleLocalStatusFlip when sendAt passes (or via
  // reconcileScheduledMessages after a reload).
  await storeMessage({
    id: messageId,
    chatId: chat.id,
    senderId: user.id,
    senderUsername: user.username,
    senderDeviceId: currentDeviceId,
    content,
    timestamp: Date.now(),
    createdAt: Date.now(),
    messageType: payload.kind === 'group' ? 4 : 2,
    isOutgoing: true,
    status: 'scheduled',
    type: 'TEXT',
    isPinned: false,
    editedAt: 0,
    replyTo,
    replyToOriginalSenderId: (metadata?.replyTo as { originalSenderId?: string } | undefined)?.originalSenderId,
    metadata: enrichedMetadata,
  });

  void deps.queryClient.invalidateQueries({
    queryKey: queryKeys.messages.chat(chat.id),
  });

  scheduleLocalStatusFlip(messageId, sendAt, () => {
    void deps.queryClient.invalidateQueries({
      queryKey: queryKeys.messages.chat(chat.id),
    });
  });

  return { messageId, sendAt };
}

/** Cancel a pending scheduled message: server row + local copy. */
export async function cancelScheduledMessage(
  chatId: string,
  messageId: string,
  deps: Pick<ScheduleMessageDeps, 'commandBus' | 'queryClient'>,
): Promise<void> {
  const { commandBus, queryClient } = deps;
  if (!commandBus) throw new Error(t('scheduled.busUnavailable'));

  await commandBus.sendCommand('message.schedule_cancel', {
    chatId,
    messageId,
  } as unknown as Record<string, unknown>);

  const { deleteMessage } = await import('@/lib/messages');
  await deleteMessage(messageId);
  void queryClient.invalidateQueries({
    queryKey: queryKeys.messages.chat(chatId),
  });
}

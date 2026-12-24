/**
 * system.* command implementations.
 *
 * Extracted from command-handlers.ts (RULES.md §1.11): maintenance
 * commands — permission checks plus pending-message cleanup.
 *
 * Directives 2026-09-24 (iteration #62):
 *   - system.export_chat REMOVED — in an E2EE architecture the server
 *     cannot see message content, so a server-side export was a stub that
 *     returned a URL to a non-existent route. Chat export is now built
 *     entirely on the client from its decrypted IndexedDB copy.
 *   - system.report_message REMOVED — there is no moderation inbox to
 *     deliver reports to ("жаловаться некому и некуда").
 *   - system.clear_chat stays: it synchronizes the offline pending queue
 *     across the sender's devices.
 */
import type { SystemClearChatPayload } from '../../types.js';
import { prisma } from '../../../prisma/client.js';
import { verifyChatParticipant } from './command-helpers.js';

export async function clearChat(payload: SystemClearChatPayload, issuerId: string): Promise<{ cleared: boolean }> {
  await verifyChatParticipant(payload.chatId, issuerId);

  if (payload.clearFor === 'everyone') {
    const chatUser = await prisma.chatUser.findUnique({
      where: { chatId_userId: { chatId: payload.chatId, userId: issuerId } },
      select: { role: true },
    });

    if (!chatUser || !['OWNER', 'ADMIN'].includes(chatUser.role)) {
      throw new Error('Только владелец или админ может очистить чат для всех');
    }

    // Only delete pending messages (offline queue)
    // Delivered messages are not stored on server
    await prisma.$executeRaw`
      DELETE FROM messages
      WHERE "chatId" = ${payload.chatId}
        AND metadata ? 'pendingDeviceId'
    `;
  }

  return { cleared: true };
}

/**
 * Command-bus orchestrator.
 *
 * Decomposed (RULES.md §1.11) from the original 1800-line monolith into:
 *   - command-security.ts  — rate limiting + replay protection
 *   - command-schemas.ts   — zod wire contracts
 *   - command-helpers.ts   — shared lookup/cleanup helpers
 *   - command-events.ts    — ack/error/command_event delivery
 *   - command-impl-*.ts    — per-domain implementations
 *
 * This module keeps only the pipeline: validate envelope → guard →
 * execute → ack → broadcast.
 */
import { WebSocketManager } from '../../manager.js';
import type { WebSocketClient } from '../client.js';
import {
  WSMessage,
  CommandMessage,
  CommandType,
  CommandPayload,
  MessageDeletePayload,
  MessageEditPayload,
  MessagePinPayload,
  MessageUnpinPayload,
  MessageReactPayload,
  MessageUnreactPayload,
  ChatDeletePayload,
  ChatLeavePayload,
  ChatUpdatePayload,
  ChatMutePayload,
  ChatUnmutePayload,
  ChatPinPayload,
  ChatUnpinPayload,
  ChatArchivePayload,
  ChatUnarchivePayload,
  FolderCreatePayload,
  FolderUpdatePayload,
  FolderDeletePayload,
  FolderAddChatPayload,
  FolderRemoveChatPayload,
  FolderReorderPayload,
  ParticipantAcceptPayload,
  ParticipantAddPayload,
  ParticipantBanPayload,
  ParticipantRemovePayload,
  ParticipantDeclinePayload,
  ParticipantRoleUpdatePayload,
  ParticipantUnbanPayload,
  SystemClearChatPayload,
  MediaDeliveryRefusedPayload,
  MessageSchedulePayload,
  MessageScheduleCancelPayload,
} from '../../types.js';
import { checkPermission } from '../permissions.js';
import {
  commandTotal,
  commandLatency,
  commandErrors,
  replayAttacks,
  rateLimited,
  pendingCommands,
} from '../../../metrics/command-bus-metrics.js';
import { rateLimiter, replayProtection, commandLogger } from './command-security.js';
import { commandSchemas } from './command-schemas.js';
import {
  broadcastCommandEvent,
  sendCommandAck,
  sendCommandError,
} from './command-events.js';
import {
  deleteMessage,
  editMessage,
  pinMessage,
  unpinMessage,
  reactToMessage,
  unreactFromMessage,
} from './command-impl-messages.js';
import {
  deleteChat,
  leaveChat,
  updateChat,
  muteChat,
  unmuteChat,
  pinChat,
  unpinChat,
  archiveChat,
  unarchiveChat,
} from './command-impl-chats.js';
import {
  createFolder,
  updateFolder,
  deleteFolder,
  addChatToFolder,
  removeChatFromFolder,
  reorderFolder,
} from './command-impl-folders.js';
import {
  acceptParticipantInvite,
  addParticipant,
  banParticipant,
  declineParticipantInvite,
  removeParticipant,
  unbanParticipant,
  updateParticipantRole,
} from './command-impl-participants.js';
import {
  clearChat,
} from './command-impl-system.js';
import { mediaDeliveryRefused } from './command-impl-media.js';
import {
  cancelScheduledMessageCommand,
  scheduleMessageCommand,
} from './command-impl-scheduled.js';

// ==================== Command Handler ====================

export async function handleCommand(
  message: WSMessage<CommandMessage>,
  client: WebSocketClient,
  manager: WebSocketManager
): Promise<void> {
  const { payload: commandMsg } = message;
  const { commandId, command, payload, metadata } = commandMsg;
  const userId = client.getUserId();
  const deviceId = client.getDeviceId();
  const startTime = Date.now();

  try {
    // SECURITY: `metadata.issuer` is client-supplied and is echoed back to
    // every recipient in the command_event broadcast. Receivers use it to
    // attribute the command to its author (e.g. "who edited this message"),
    // so a spoofed issuer lets one participant impersonate another. Reject
    // any envelope whose issuer userId does not match the authenticated
    // session, and always broadcast the authoritative server-side identity.
    const issuerUserId = metadata?.issuer?.userId;
    if (issuerUserId !== userId) {
      commandLogger.warn(
        { commandId, command, userId, issuerUserId },
        'Command issuer mismatch — rejecting',
      );
      commandErrors.inc({ type: command, error: 'issuer_mismatch' });

      await sendCommandError(client, {
        commandId,
        commandType: command,
        error: {
          code: 'ISSUER_MISMATCH',
          message: 'Command issuer does not match the authenticated session',
        },
      });
      return;
    }

    // Authoritative issuer for all downstream broadcasts (replaces any
    // client-supplied deviceId with the one from the live WS session).
    // signalDeviceId is included so RECEIVERS can decrypt encrypted command
    // payloads: the Signal session is keyed by (userId, signalDeviceId),
    // not by the WS session UUID.
    const issuer = {
      userId,
      deviceId,
      signalDeviceId: client.getSignalDeviceId(),
    };

    commandLogger.info({
      commandId,
      userId,
      command,
      encrypted: metadata.encrypted,
      priority: metadata.priority,
    }, 'Processing command');

    // Update pending commands gauge
    pendingCommands.inc();

    // 1. Replay attack protection
    if (await replayProtection.isDuplicate(commandId)) {
      commandLogger.warn({ commandId, userId }, 'Replay attack detected');
      replayAttacks.inc();

      await sendCommandAck(client, {
        commandId,
        commandType: command,
        status: 'executed',
        executedAt: Date.now(),
        result: { fromCache: true },
      });
      pendingCommands.dec();
      return;
    }

    // 2. Rate limiting
    const isHeavyCommand = ['chat.delete', 'system.clear_chat', 'system.export_chat'].includes(command);
    const rateLimitOk = isHeavyCommand
      ? await rateLimiter.checkHeavyCommandLimit(userId)
      : await rateLimiter.checkLimit(userId, command, 20, 60 * 1000);

    if (!rateLimitOk) {
      commandLogger.warn({ userId, command }, 'Rate limit exceeded');

      if (isHeavyCommand) {
        rateLimited.inc({ userId, commandType: command });
      }

      await sendCommandError(client, {
        commandId,
        commandType: command,
        error: { code: 'RATE_LIMIT_EXCEEDED', message: 'Слишком много команд.' },
      });
      pendingCommands.dec();
      return;
    }

    // 3. Validate payload
    // ENCRYPTED PAYLOADS: clients with `encrypt: true` wrap the payload as
    // `{ encryptedBase64, encryptionType }`. The plaintext is only
    // recoverable by the recipients' Signal sessions — the server routes
    // the blob opaquely (broadcastCommandEvent passes it through), and the
    // receiving clients decrypt + apply it locally (see useChatWebSocket's
    // command_event handler). Zod validation and field-based permission
    // checks cannot see inside, so both are skipped for encrypted envelopes;
    // the auth layer still guarantees the issuer identity.
    const isEncryptedPayload =
      typeof payload === 'object' &&
      payload !== null &&
      'encryptedBase64' in payload &&
      'encryptionType' in payload;

    const schema = commandSchemas[command];
    if (!schema) {
      commandLogger.error({ commandId, command }, 'Unknown command type');
      commandErrors.inc({ type: command, error: 'unknown_command' });

      await sendCommandError(client, {
        commandId,
        commandType: command,
        error: { code: 'UNKNOWN_COMMAND', message: `Неизвестная команда: ${command}` },
      });
      pendingCommands.dec();
      return;
    }

    if (!isEncryptedPayload) {
      const validationResult = schema.safeParse(payload);
      if (!validationResult.success) {
        commandLogger.error({ commandId, command, errors: validationResult.error.issues }, 'Payload validation failed');
        commandErrors.inc({ type: command, error: 'validation_error' });

        await sendCommandError(client, {
          commandId,
          commandType: command,
          error: { code: 'VALIDATION_ERROR', message: 'Некорректные данные команды' },
        });
        pendingCommands.dec();
        return;
      }
    }

    // 4. Check permissions (skip for system events and encrypted payloads —
    // the latter expose no readable fields server-side; recipients validate
    // after decrypting).
    const needsPermission = !command.startsWith('system.') && !isEncryptedPayload;
    if (needsPermission) {
      const hasPermission = await checkPermission(userId, command, payload as CommandPayload);
      if (!hasPermission) {
        commandLogger.warn({ commandId, command, userId }, 'Permission denied');
        commandErrors.inc({ type: command, error: 'permission_denied' });

        await sendCommandError(client, {
          commandId,
          commandType: command,
          error: { code: 'PERMISSION_DENIED', message: 'Недостаточно прав' },
        });
        pendingCommands.dec();
        return;
      }
    }

    // 5. Execute command.
    // ENCRYPTED PAYLOADS: handlers read plain fields (messageId, chatId …)
    // which an encrypted envelope does not expose — the server cannot and
    // should not apply server-side effects for them. Act as an opaque relay:
    // the receiving clients decrypt and apply the command locally.
    const result = isEncryptedPayload
      ? ({ relayed: true } as unknown)
      : await executeCommand(command, payload, userId, manager, {
          deviceId,
          signalDeviceId: client.getSignalDeviceId(),
        });

    // 6. Send ack
    await sendCommandAck(client, {
      commandId,
      commandType: command,
      status: 'executed',
      executedAt: Date.now(),
      result,
    });

    // 7. Broadcast event to other devices/users
    await broadcastCommandEvent(commandMsg, result, manager, issuer);

    // Record metrics
    const latency = (Date.now() - startTime) / 1000;
    commandTotal.inc({ type: command, status: 'success' });
    commandLatency.observe({ type: command }, latency);

    commandLogger.info({
      commandId,
      command,
      latency,
      result,
    }, 'Command executed successfully');

    pendingCommands.dec();

  } catch (error) {
    const latency = (Date.now() - startTime) / 1000;
    commandTotal.inc({ type: command, status: 'error' });
    commandErrors.inc({ type: command, error: 'execution_failed' });

    commandLogger.error({
      commandId,
      command,
      error: error instanceof Error ? error.message : 'Unknown error',
      latency,
    }, 'Command execution failed');

    await sendCommandError(client, {
      commandId,
      commandType: command,
      error: { code: 'COMMAND_FAILED', message: error instanceof Error ? error.message : 'Ошибка' },
    });
    pendingCommands.dec();
  }
}

export async function executeCommand(
  command: CommandType,
  payload: CommandPayload,
  issuerId: string,
  manager: WebSocketManager,
  /** Live-session device identity — required by scheduled-message
   * commands (the transit row must know the scheduling device); other
   * commands ignore it. Optional so unit tests can omit it. */
  issuerDevice?: { deviceId: string; signalDeviceId: number }
): Promise<unknown> {
  switch (command) {
    case 'message.delete': return await deleteMessage(payload as MessageDeletePayload, issuerId);
    case 'message.edit': return await editMessage(payload as MessageEditPayload, issuerId);
    case 'message.pin': return await pinMessage(payload as MessagePinPayload, issuerId);
    case 'message.unpin': return await unpinMessage(payload as MessageUnpinPayload, issuerId);
    case 'message.react': return await reactToMessage(payload as MessageReactPayload, issuerId);
    case 'message.unreact': return await unreactFromMessage(payload as MessageUnreactPayload, issuerId);
    case 'message.schedule':
      return await scheduleMessageCommand(
        payload as MessageSchedulePayload,
        issuerId,
        issuerDevice ?? { deviceId: 'unknown', signalDeviceId: 0 },
      );
    case 'message.schedule_cancel':
      return await cancelScheduledMessageCommand(payload as MessageScheduleCancelPayload, issuerId);

    case 'chat.delete': return await deleteChat(payload as ChatDeletePayload, issuerId);
    case 'chat.leave': return await leaveChat(payload as ChatLeavePayload, issuerId);
    case 'chat.update': return await updateChat(payload as ChatUpdatePayload, issuerId);
    case 'chat.mute': return await muteChat(payload as ChatMutePayload, issuerId);
    case 'chat.unmute': return await unmuteChat(payload as ChatUnmutePayload, issuerId);
    case 'chat.pin': return await pinChat(payload as ChatPinPayload, issuerId);
    case 'chat.unpin': return await unpinChat(payload as ChatUnpinPayload, issuerId);
    case 'chat.archive': return await archiveChat(payload as ChatArchivePayload, issuerId);
    case 'chat.unarchive': return await unarchiveChat(payload as ChatUnarchivePayload, issuerId);

    case 'folder.create': return await createFolder(payload as FolderCreatePayload, issuerId);
    case 'folder.update': return await updateFolder(payload as FolderUpdatePayload, issuerId);
    case 'folder.delete': return await deleteFolder(payload as FolderDeletePayload, issuerId);
    case 'folder.add_chat': return await addChatToFolder(payload as FolderAddChatPayload, issuerId);
    case 'folder.remove_chat': return await removeChatFromFolder(payload as FolderRemoveChatPayload, issuerId);
    case 'folder.reorder': return await reorderFolder(payload as FolderReorderPayload, issuerId);

    case 'participant.add': return await addParticipant(payload as ParticipantAddPayload, issuerId, manager);
    case 'participant.remove': return await removeParticipant(payload as ParticipantRemovePayload, issuerId);
    case 'participant.role_update': return await updateParticipantRole(payload as ParticipantRoleUpdatePayload, issuerId);
    // ==================== GV2 private groups (feature 2026-12-23) ====================
    case 'participant.accept': return await acceptParticipantInvite(payload as ParticipantAcceptPayload, issuerId, manager);
    case 'participant.decline': return await declineParticipantInvite(payload as ParticipantDeclinePayload, issuerId, manager);
    case 'participant.ban': return await banParticipant(payload as ParticipantBanPayload, issuerId, manager);
    case 'participant.unban': return await unbanParticipant(payload as ParticipantUnbanPayload, issuerId, manager);

    case 'system.clear_chat': return await clearChat(payload as SystemClearChatPayload, issuerId);

    // device.verification_request (client→server) удалён (#63): клиенты
    // эту команду НЕ отправляют — бэкенд сам шлёт её верифицированному
    // устройству из POST /devices/:id/verification-code (server→client,
    // живой протокол — тип и схема сохранены).

    case 'media.delivery_refused':
      return await mediaDeliveryRefused(payload as MediaDeliveryRefusedPayload, issuerId);

    default: throw new Error(`Unknown command: ${command}`);
  }
}

// ==================== Exports (stable API surface) ====================

export { commandSchemas } from './command-schemas.js';
export { broadcastSystemEvent } from './command-events.js';
export { broadcastCommandEvent, sendCommandAck, sendCommandError } from './command-events.js';
export { RateLimiter, ReplayProtection } from './command-security.js';

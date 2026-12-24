/**
 * Command-bus event delivery: acks, errors, command_event fan-out and
 * system-event broadcast.
 *
 * Extracted from command-handlers.ts (RULES.md §1.11): everything
 * that puts a command outcome on the wire (online send or offline
 * PendingCommand persistence) lives here.
 */
import type {
  CommandIssuer,
  CommandMessage,
  CommandType,
  CommandPayload,
  CommandAckPayload,
  CommandEventPayload,
  CommandErrorPayload,
} from '../../types.js';
import type { WebSocketManager } from '../../manager.js';
import type { WebSocketClient } from '../client.js';
import { prisma } from '../../../prisma/client.js';
import { pendingCommands } from '../../../metrics/command-bus-metrics.js';
import { commandLogger } from './command-security.js';
import { asJson, getAffectedUsers } from './command-helpers.js';

export async function sendCommandAck(
  client: WebSocketClient,
  payload: CommandAckPayload
): Promise<void> {
  client.send({
    type: 'command_ack',
    payload,
    timestamp: Date.now(),
    id: crypto.randomUUID(),
  });
}

export async function sendCommandError(
  client: WebSocketClient,
  payload: Omit<CommandErrorPayload, 'timestamp'>
): Promise<void> {
  client.send({
    type: 'command_error',
    payload: { ...payload, timestamp: Date.now() },
    timestamp: Date.now(),
    id: crypto.randomUUID(),
  });
}

/**
 * Commands that MUST be echoed back to the SENDER's own device.
 *
 * `folder.create` generates the entity id SERVER-SIDE — the client cannot
 * build a local echo and instead resolves its promise from the
 * command_event result (result.folderId). Skipping the sender's device for
 * such commands made the promise hang forever on single-device accounts
 * and the folder never appeared in the sender's local IndexedDB.
 */
const ECHO_TO_SENDER_COMMANDS = new Set<CommandType>([
  'folder.create',
  // All folder.* commands are PER-USER state whose client-side persistence
  // happens ONLY in the command_event handler (the issuing client does no
  // optimistic local write — see useChatMessages folder helpers). Without
  // the echo, a single-device user would never write the mutation to their
  // own IndexedDB: folder.update/delete/add_chat/remove_chat/reorder would
  // silently no-op locally (they were only delivered to the issuer's OTHER
  // devices).
  'folder.update',
  'folder.delete',
  'folder.add_chat',
  'folder.remove_chat',
  'folder.reorder',
]);

/**
 * Извлекает chatId для role-enrichment: plaintext-команды несут его в
 * payload.chatId, E2EE-конверты — в непрозрачном routingChatId.
 */
function resolveChatIdForRole(payload: CommandPayload): string | undefined {
  if (typeof payload !== 'object' || payload === null) return undefined;
  if ('routingChatId' in payload && typeof (payload as { routingChatId?: unknown }).routingChatId === 'string') {
    return (payload as { routingChatId: string }).routingChatId;
  }
  if ('chatId' in payload && typeof (payload as { chatId?: unknown }).chatId === 'string') {
    return (payload as { chatId: string }).chatId;
  }
  return undefined;
}

export async function broadcastCommandEvent(
  commandMsg: CommandMessage,
  result: unknown,
  manager: WebSocketManager,
  /** Authoritative issuer validated by handleCommand (never client-supplied). */
  issuer: { userId: string; deviceId: string; signalDeviceId?: number }
): Promise<void> {
  const { command, payload } = commandMsg;

  // Allow command handlers to provide explicit affected users (for chat.delete before cascade delete)
  let targetUserIds: string[];
  const resultObj = result && typeof result === 'object' ? (result as Record<string, unknown>) : null;
  if (resultObj && Array.isArray(resultObj['affectedUserIds'])) {
    targetUserIds = resultObj['affectedUserIds'] as string[];
  } else if (
    typeof payload === 'object' &&
    payload !== null &&
    'routingChatId' in payload &&
    typeof (payload as { routingChatId?: unknown }).routingChatId === 'string'
  ) {
    // ENCRYPTED command envelopes carry a routing hint (chatId) the server
    // can read — use it to resolve the chat's participants. Without this
    // branch the fallback resolved ZERO recipients and the command_event
    // was silently delivered to nobody.
    const routingChatId = (payload as { routingChatId: string }).routingChatId;
    const chatUsers = await prisma.chatUser.findMany({
      where: { chatId: routingChatId },
      select: { userId: true },
    });
    targetUserIds = chatUsers.map((cu) => cu.userId);
  } else {
    targetUserIds = await getAffectedUsers(command, payload, issuer.userId);
  }

  // Модерационное role-enrichment (итерация #56): E2EE-клиенты не могут
  // сами проверить полномочия issuer на чужое message.delete — сервер
  // прикладывает его роль в чате команды (только GROUP/CHANNEL; PRIVATE не
  // имеет модерации). Роль не секрет: она и так раздаётся списком
  // участников через REST. Поле читает ws-command-message-ops.ts.
  let enrichedIssuer: CommandIssuer = issuer;
  const roleChatId = resolveChatIdForRole(payload);
  if (roleChatId) {
    const issuerChatUser = await prisma.chatUser.findUnique({
      where: { chatId_userId: { chatId: roleChatId, userId: issuer.userId } },
      select: { role: true, chat: { select: { type: true } } },
    });
    if (issuerChatUser && ['GROUP', 'CHANNEL'].includes(issuerChatUser.chat.type)) {
      enrichedIssuer = { ...issuer, chatRole: issuerChatUser.role };
    }
  }

  const eventPayload: CommandEventPayload = {
    commandId: commandMsg.commandId,
    commandType: command,
    issuer: enrichedIssuer,
    timestamp: Date.now(),
    payload: commandMsg.payload,
    result,
  };

  for (const targetUserId of targetUserIds) {
    // Get ALL active devices for the target user from database
    const userDevices = await prisma.device.findMany({
      where: {
        userId: targetUserId,
        isActive: true
      },
      select: { deviceId: true }
    });

    for (const device of userDevices) {
      const deviceId = device.deviceId;

      // Skip sender's device — the sender already has the local echo.
      // EXCEPT for ECHO_TO_SENDER_COMMANDS (see above): those carry a
      // server-generated id the sender's client needs to learn.
      if (deviceId === issuer.deviceId && !ECHO_TO_SENDER_COMMANDS.has(command)) {
        continue;
      }

      const targetClient = manager.getClient(deviceId);
      if (targetClient && targetClient.isOpen()) {
        // Online: send immediately
        targetClient.send({
          type: 'command_event',
          payload: eventPayload,
          timestamp: Date.now(),
          id: crypto.randomUUID(),
        });
      } else {
        // Offline: store as pending command for later delivery.
        // issuer в metadata заменяется на enriched — иначе при replay
        // (pending-delivery.ts читает metadata.issuer) модерационная
        // роль потерялась бы для офлайн-получателей.
        try {
          await prisma.pendingCommand.create({
            data: {
              id: `cmd-${commandMsg.commandId}-${deviceId}`,
              userId: targetUserId,
              deviceId: deviceId,
              commandType: command,
              payload: asJson(commandMsg.payload),
              metadata: asJson({ ...commandMsg.metadata, issuer: enrichedIssuer }),
              expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), // 7 days TTL
            },
          });
          pendingCommands.inc(); // Track pending commands metric
        } catch (error) {
          commandLogger.error({
            commandId: commandMsg.commandId,
            deviceId,
            error: error instanceof Error ? error.message : 'Unknown error'
          }, 'Failed to store pending command');
        }
      }
    }
  }
}

// ==================== System Event Broadcast (F8) ====================

/**
 * Broadcast a SYSTEM command event (no issuer / no ack) to the given
 * target users' devices. Used by:
 *
 *   - `services/chats.ts:createGroupChat` → emits `system.chat_created`
 *     to all initial participants (including the creator).
 *   - `command-impl-participants.ts:addParticipant` → emits
 *     `system.participant_joined` to all current participants
 *     (including the newly-added user).
 *
 * Unlike `broadcastCommandEvent`, system events:
 *   - Have `issuer = { userId: 'system', deviceId: 'system' }` (a
 *     sentinel — no real device will match it, so we never skip any
 *     recipient on the "sender's current device" check).
 *   - Don't carry a `commandId` from a client envelope — we generate
 *     a server-side `sys-<uuid>` so the client's command-bus dedup
 *     logic (which keys on commandId) treats each one as unique.
 *   - Are best-effort persisted as `PendingCommand` rows for offline
 *     devices with a 7-day TTL (same as regular command events).
 *
 * Errors per-device are logged but do NOT abort the broadcast —
 * a failure storing one user's pending command shouldn't prevent
 * other participants from receiving the event.
 *
 * @param command The system command type (must be in `system.*` namespace)
 * @param payload The system event payload (validated against `commandSchemas[command]`)
 * @param targetUserIds User IDs to deliver to (across ALL their active devices)
 * @param manager The WebSocket manager (used to look up online clients)
 */
export async function broadcastSystemEvent(
  command: CommandType,
  payload: CommandPayload,
  targetUserIds: string[],
  manager: WebSocketManager | null,
): Promise<void> {
  // Server-side commandId — `sys-<uuid>` prefix lets clients identify
  // system-originated events if they ever need to.
  const commandId = `sys-${crypto.randomUUID()}`;
  const issuer = { userId: 'system', deviceId: 'system' };
  const eventPayload: CommandEventPayload = {
    commandId,
    commandType: command,
    issuer,
    timestamp: Date.now(),
    payload,
    result: {},
  };

  for (const targetUserId of targetUserIds) {
    // Look up the user's active devices from the DB. We need the
    // deviceId (session UUID, e.g. "dev_xxx") to find the right WS
    // client in the manager AND to store pending commands for offline
    // delivery.
    const userDevices = await prisma.device.findMany({
      where: {
        userId: targetUserId,
        isActive: true,
      },
      select: { deviceId: true },
    });

    for (const device of userDevices) {
      const deviceId = device.deviceId;
      // Skip the "system" sentinel — would never match a real device
      // anyway, but defensive.
      if (deviceId === 'system') continue;

      // Try to deliver online first.
      const targetClient = manager?.getClient(deviceId);
      if (targetClient && targetClient.isOpen()) {
        try {
          targetClient.send({
            type: 'command_event',
            payload: eventPayload,
            timestamp: Date.now(),
            id: crypto.randomUUID(),
          });
        } catch (err) {
          commandLogger.error(
            {
              commandId,
              command,
              userId: targetUserId,
              deviceId,
              error: err instanceof Error ? err.message : String(err),
            },
            'broadcastSystemEvent: failed to send online command_event',
          );
        }
        continue;
      }

      // Offline: store as pending command for later delivery.
      try {
        await prisma.pendingCommand.create({
          data: {
            id: `${commandId}-${deviceId}`,
            userId: targetUserId,
            deviceId,
            commandType: command,
            payload: asJson(payload),
            metadata: asJson({
              issuer,
              encrypted: false,
              priority: 'normal',
            }),
            expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
          },
        });
        pendingCommands.inc();
      } catch (err) {
        commandLogger.error(
          {
            commandId,
            command,
            userId: targetUserId,
            deviceId,
            error: err instanceof Error ? err.message : String(err),
          },
          'broadcastSystemEvent: failed to store pending command',
        );
      }
    }
  }
}

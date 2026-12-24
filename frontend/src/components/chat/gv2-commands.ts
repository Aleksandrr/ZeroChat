/**
 * GV2 private groups (feature 2026-12-23) — participant-lifecycle commands.
 *
 * accept / decline / ban / unban are issued ONLY from lazily-mounted UI
 * (PendingInviteBanner, GroupChatInfo, Gv2AdminSections), so the senders
 * live in this module — imported by those lazy chunks and NEVER by the
 * initial bundle (bundle-budget compensation, RULES.md §10.2/§10.4).
 *
 * Same wire pattern as GroupEditDialog: commandBus.sendCommand with
 * { encrypt: false } — the payloads carry no secrets (server enforces
 * the GV2 permission ladder anyway).
 */

import type { CommandBus } from '@/lib/command-bus';

function freshCommandId(): string {
  return `cmd-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
}

/** Invited member accepts their pending membership. */
export async function sendAcceptInvite(commandBus: CommandBus, chatId: string): Promise<void> {
  await commandBus.sendCommand(
    'participant.accept',
    { commandId: freshCommandId(), chatId },
    { encrypt: false },
  );
}

/** Invited member declines — removes the pending membership. */
export async function sendDeclineInvite(commandBus: CommandBus, chatId: string): Promise<void> {
  await commandBus.sendCommand(
    'participant.decline',
    { commandId: freshCommandId(), chatId },
    { encrypt: false },
  );
}

/** Ban a user from the group (removes membership + blocks re-entry). */
export async function sendBanParticipant(
  commandBus: CommandBus,
  chatId: string,
  userId: string,
  reason?: string,
): Promise<void> {
  await commandBus.sendCommand(
    'participant.ban',
    { commandId: freshCommandId(), chatId, userId, reason },
    { encrypt: false },
  );
}

/** Lift a ban. */
export async function sendUnbanParticipant(
  commandBus: CommandBus,
  chatId: string,
  userId: string,
): Promise<void> {
  await commandBus.sendCommand(
    'participant.unban',
    { commandId: freshCommandId(), chatId, userId },
    { encrypt: false },
  );
}

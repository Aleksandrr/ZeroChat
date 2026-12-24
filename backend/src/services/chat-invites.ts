/**
 * Invite links: creation and joining by code.
 * Extracted from services/chats.ts (RULES.md §1.11).
 */
import { prisma } from '../prisma/client.js';
import crypto from 'crypto';
import { CHAT_LIMITS } from './chats.js';
import { ChatError } from './chats.js';
import type { InviteLinkResult, JoinResult } from './chats.js';

// ==================== Invite Link Operations ====================

/**
 * Создать ссылку-приглашение
 */
export async function createInviteLink(
  chatId: string,
  userId: string,
  expiresInHours: number = CHAT_LIMITS.DEFAULT_INVITE_EXPIRY_HOURS
): Promise<InviteLinkResult> {
  const chat = await prisma.chat.findUnique({
    where: { id: chatId },
    include: { chatUsers: true },
  });

  if (!chat || !chat.isGroup) {
    throw new ChatError('Group not found', 'GROUP_NOT_FOUND', 404);
  }

  // GV2 inviteLinkAccess (feature 2026-12-23): the per-group access level
  // decides who may mint invite links; DISABLED blocks creation entirely.
  const me = chat.chatUsers.find((cu) => cu.userId === userId);
  if (!me || me.status !== 'ACTIVE') {
    throw new ChatError('Access denied', 'ACCESS_DENIED', 403);
  }
  switch (chat.inviteLinkAccess) {
    case 'DISABLED':
      throw new ChatError('Invite links are disabled for this group', 'INVITE_LINKS_DISABLED', 403);
    case 'ALL_MEMBERS':
      break; // any active member
    default: // ADMIN_AND_OWNER
      if (!['OWNER', 'ADMIN'].includes(me.role)) {
        throw new ChatError('Only the owner or an admin can create invite links', 'ACCESS_DENIED', 403);
      }
  }

  const inviteCode = crypto.randomBytes(16).toString('hex');
  const expiresAt = new Date(Date.now() + expiresInHours * 60 * 60 * 1000);

  await prisma.chat.update({
    where: { id: chatId },
    data: { inviteCode, inviteCodeExpiresAt: expiresAt },
  });

  return {
    chatId,
    inviteCode,
    expiresAt: expiresAt.toISOString(),
    inviteUrl: `/invite/${inviteCode}`,
  };
}

/**
 * Присоединиться к группе по приглашению
 */
export async function joinByInvite(
  code: string,
  userId: string
): Promise<JoinResult> {
  const chat = await prisma.chat.findUnique({
    where: { inviteCode: code },
    include: { chatUsers: true },
  });

  if (!chat) {
    throw new ChatError('Invalid invite code', 'INVALID_INVITE', 404);
  }

  if (chat.inviteCodeExpiresAt && new Date() > chat.inviteCodeExpiresAt) {
    throw new ChatError('Invite link expired', 'INVITE_EXPIRED', 400);
  }

  // GV2 ban list (feature 2026-12-23): banned users cannot re-enter via
  // link, and cannot even submit a join request.
  const banned = await prisma.chatBan.findUnique({
    where: { chatId_userId: { chatId: chat.id, userId } },
  });
  if (banned) {
    throw new ChatError('You are banned from this group', 'USER_BANNED', 403);
  }

  const myMembership = chat.chatUsers.find((cu) => cu.userId === userId);
  if (myMembership?.status === 'ACTIVE') {
    return {
      chatId: chat.id,
      chatName: chat.name,
      isNewChat: false,
      message: 'You are already a member of this group',
    };
  }
  if (myMembership?.status === 'PENDING') {
    return {
      chatId: chat.id,
      chatName: chat.name,
      isNewChat: false,
      message: 'You have a pending invitation to this group',
    };
  }

  if (chat.requireApproval) {
    const existingRequest = await prisma.chatJoinRequest.findUnique({
      where: { chatId_userId: { chatId: chat.id, userId } },
    });

    if (existingRequest?.status === 'PENDING') {
      throw new ChatError('Join request already pending', 'ALREADY_PENDING', 400);
    }

    if (!existingRequest || existingRequest.status === 'REJECTED') {
      await prisma.chatJoinRequest.create({
        data: { chatId: chat.id, userId, status: 'PENDING' },
      });
    }

    return {
      chatId: chat.id,
      chatName: chat.name,
      isNewChat: false,
      requiresApproval: true,
      message: 'Join request submitted, waiting for approval',
    };
  }

  await prisma.chatUser.create({
    data: { chatId: chat.id, userId, role: 'MEMBER', status: 'ACTIVE' },
  });

  return {
    chatId: chat.id,
    chatName: chat.name,
    isNewChat: true,
    message: 'You have joined the group',
  };
}

// ==================== GV2 private groups (feature 2026-12-23) ====================

/**
 * Revoke the invite link: clears the code so the old URL stops working.
 * Same access gate as creation (inviteLinkAccess).
 */
export async function revokeInviteLink(chatId: string, userId: string): Promise<void> {
  const chat = await prisma.chat.findUnique({
    where: { id: chatId },
    include: { chatUsers: true },
  });
  if (!chat || !chat.isGroup) {
    throw new ChatError('Group not found', 'GROUP_NOT_FOUND', 404);
  }
  const me = chat.chatUsers.find((cu) => cu.userId === userId);
  if (!me || me.status !== 'ACTIVE') {
    throw new ChatError('Access denied', 'ACCESS_DENIED', 403);
  }
  switch (chat.inviteLinkAccess) {
    case 'DISABLED':
      // Nothing to revoke, but do not leak the setting — same 403.
      throw new ChatError('Invite links are disabled for this group', 'INVITE_LINKS_DISABLED', 403);
    case 'ALL_MEMBERS':
      break;
    default:
      if (!['OWNER', 'ADMIN'].includes(me.role)) {
        throw new ChatError('Only the owner or an admin can revoke invite links', 'ACCESS_DENIED', 403);
      }
  }
  await prisma.chat.update({
    where: { id: chatId },
    data: {
      inviteCode: null,
      inviteCodeExpiresAt: null,
      inviteLinkRevokedAt: new Date(),
    },
  });
}

/**
 * Reset (rotate) the invite link: revoke + mint a fresh code in one step.
 */
export async function resetInviteLink(
  chatId: string,
  userId: string,
  expiresInHours: number = CHAT_LIMITS.DEFAULT_INVITE_EXPIRY_HOURS
): Promise<InviteLinkResult> {
  await revokeInviteLink(chatId, userId);
  return createInviteLink(chatId, userId, expiresInHours);
}

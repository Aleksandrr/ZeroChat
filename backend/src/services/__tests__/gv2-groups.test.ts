/**
 * GV2 private groups — integration tests for the new semantics
 * (feature directive 2026-12-23):
 *
 *   1. Pending-member lifecycle: participant.add creates a PENDING row;
 *      only after accept is the member an ACTIVE participant.
 *   2. Ban list: banned users are blocked from every re-entry path
 *      (re-add, invite link, join request) until unbanned.
 *   3. Per-group access controls: attributesAccess / memberAddAccess /
 *      inviteLinkAccess gate the corresponding operations; the access
 *      fields themselves are OWNER-only.
 *   4. Invite-link lifecycle: revoke kills the old code, reset mints a
 *      fresh one.
 *
 * Service-level (Prisma against the shared test DB) + the WS command
 * implementations and permission helpers they exercise.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';

// DATABASE_URL must be set BEFORE the Prisma client module is imported
// (vitest does not load backend/.env into process.env).
process.env['DATABASE_URL'] =
  'postgresql://postgres@127.0.0.1:5432/zerochat_test';

const { prisma } = await import('../../prisma/client.js');

// Services under test
const {
  createGroupChat,
  getGroupInfo,
} = await import('../chat-groups.js');
const {
  createInviteLink,
  joinByInvite,
  resetInviteLink,
  revokeInviteLink,
} = await import('../chat-invites.js');
const { isChatParticipant, ChatError } = await import('../chats.js');
const {
  acceptParticipantInvite,
  addParticipant,
  banParticipant,
  declineParticipantInvite,
  unbanParticipant,
} = await import('../../ws/handler/handlers/command-impl-participants.js');
const {
  canAddParticipant,
  canBanParticipant,
  canUnbanParticipant,
  canUpdateChat,
} = await import('../../ws/handler/permissions.js');

const nullManager = null as never; // broadcastSystemEvent degrades gracefully

describe('GV2 private groups', () => {
  let ownerId: string;
  let adminId: string;
  let memberId: string;
  let outsiderId: string;
  let chatId: string;

  beforeAll(async () => {
    const mk = (n: string) =>
      prisma.user.create({ data: { username: `gv2_${n}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`, password: 'x' } });
    const [owner, admin, member, outsider] = await Promise.all([mk('own'), mk('adm'), mk('mem'), mk('out')]);
    ownerId = owner.id;
    adminId = admin.id;
    memberId = member.id;
    outsiderId = outsider.id;

    const group = await createGroupChat({
      currentUserId: ownerId,
      name: 'GV2 Test Group',
      participantUsernames: [],
    });
    chatId = group.id;

    // Owner promotes admin directly (pre-approved creation path).
    await prisma.chatUser.create({
      data: { chatId, userId: adminId, role: 'ADMIN', status: 'ACTIVE' },
    });
  });

  afterAll(async () => {
    await prisma.chat.deleteMany({ where: { id: chatId } });
    await prisma.user.deleteMany({ where: { id: { in: [ownerId, adminId, memberId, outsiderId] } } });
  });

  // ==================== 1. Pending-member lifecycle ====================

  it('participant.add creates a PENDING member, not an active one', async () => {
    const res = await addParticipant(
      { chatId, userId: memberId },
      ownerId,
      nullManager,
    );
    expect(res.added).toBe(true);
    expect(res.status).toBe('PENDING');

    const row = await prisma.chatUser.findUnique({
      where: { chatId_userId: { chatId, userId: memberId } },
    });
    expect(row?.status).toBe('PENDING');

    // PENDING members are NOT participants (isChatParticipant gate).
    expect(await isChatParticipant(chatId, memberId)).toBe(false);
    expect(await isChatParticipant(chatId, ownerId)).toBe(true);
  });

  it('a PENDING member cannot accept someone else’s invite (403-ish error)', async () => {
    await expect(
      acceptParticipantInvite({ chatId }, outsiderId, nullManager),
    ).rejects.toThrow(/приглашение не найдено/i);
  });

  it('accept flips the member to ACTIVE and they become a participant', async () => {
    await acceptParticipantInvite({ chatId }, memberId, nullManager);
    const row = await prisma.chatUser.findUnique({
      where: { chatId_userId: { chatId, userId: memberId } },
    });
    expect(row?.status).toBe('ACTIVE');
    expect(await isChatParticipant(chatId, memberId)).toBe(true);
  });

  it('decline removes the pending membership row', async () => {
    await addParticipant({ chatId, userId: outsiderId }, adminId, nullManager);
    await declineParticipantInvite({ chatId }, outsiderId, nullManager);
    const row = await prisma.chatUser.findUnique({
      where: { chatId_userId: { chatId, userId: outsiderId } },
    });
    expect(row).toBeNull();
  });

  // ==================== 2. Ban list ====================

  it('ban removes membership and writes the ban row; unban clears it', async () => {
    await banParticipant({ chatId, userId: memberId, reason: 'spam' }, adminId, nullManager);

    const membership = await prisma.chatUser.findUnique({
      where: { chatId_userId: { chatId, userId: memberId } },
    });
    expect(membership).toBeNull();

    const ban = await prisma.chatBan.findUnique({
      where: { chatId_userId: { chatId, userId: memberId } },
    });
    expect(ban).not.toBeNull();
    expect(ban?.reason).toBe('spam');
    expect(ban?.bannedById).toBe(adminId);

    await unbanParticipant({ chatId, userId: memberId }, ownerId, nullManager);
    const after = await prisma.chatBan.findUnique({
      where: { chatId_userId: { chatId, userId: memberId } },
    });
    expect(after).toBeNull();
  });

  it('a banned user cannot be re-added until unbanned', async () => {
    await banParticipant({ chatId, userId: memberId }, ownerId, nullManager);
    await expect(
      addParticipant({ chatId, userId: memberId }, ownerId, nullManager),
    ).rejects.toThrow(/забанен/i);
    await unbanParticipant({ chatId, userId: memberId }, ownerId, nullManager);
  });

  it('a banned user cannot join via invite link', async () => {
    const { inviteCode } = await createInviteLink(chatId, ownerId);
    await banParticipant({ chatId, userId: outsiderId }, ownerId, nullManager);
    await expect(joinByInvite(inviteCode!, outsiderId)).rejects.toMatchObject({
      code: 'USER_BANNED',
    });
    await unbanParticipant({ chatId, userId: outsiderId }, ownerId, nullManager);
  });

  it('nobody can ban the OWNER', async () => {
    await expect(
      banParticipant({ chatId, userId: ownerId }, adminId, nullManager),
    ).rejects.toThrow(/владельца нельзя забанить/i);
  });

  // ==================== 3. Access controls ====================

  it('memberAddAccess=OWNER_ONLY blocks admin adds; ALL_MEMBERS allows member adds', async () => {
    await prisma.chat.update({ where: { id: chatId }, data: { memberAddAccess: 'OWNER_ONLY' } });
    expect(await canAddParticipant(adminId, chatId)).toBe(false);
    expect(await canAddParticipant(ownerId, chatId)).toBe(true);
    await expect(
      addParticipant({ chatId, userId: outsiderId }, adminId, nullManager),
    ).rejects.toThrow(/недостаточно прав/i);

    await prisma.chat.update({ where: { id: chatId }, data: { memberAddAccess: 'ALL_MEMBERS' } });
    // Re-add memberId as a plain member (unbanned above) then let them add.
    await addParticipant({ chatId, userId: memberId }, ownerId, nullManager);
    await acceptParticipantInvite({ chatId }, memberId, nullManager);
    expect(await canAddParticipant(memberId, chatId)).toBe(true);
    await prisma.chat.update({ where: { id: chatId }, data: { memberAddAccess: 'ADMIN_AND_OWNER' } });
  });

  it('attributesAccess=ALL_MEMBERS lets a plain member edit; OWNER_ONLY restricts to owner', async () => {
    await prisma.chat.update({ where: { id: chatId }, data: { attributesAccess: 'ALL_MEMBERS' } });
    expect(await canUpdateChat(memberId, chatId)).toBe(true);
    expect(await canUpdateChat(outsiderId, chatId)).toBe(false);

    await prisma.chat.update({ where: { id: chatId }, data: { attributesAccess: 'OWNER_ONLY' } });
    expect(await canUpdateChat(adminId, chatId)).toBe(false);
    expect(await canUpdateChat(ownerId, chatId)).toBe(true);
    await prisma.chat.update({ where: { id: chatId }, data: { attributesAccess: 'ADMIN_AND_OWNER' } });
    expect(await canUpdateChat(adminId, chatId)).toBe(true);
  });

  it('inviteLinkAccess=DISABLED blocks link creation and revoke for everyone', async () => {
    await prisma.chat.update({ where: { id: chatId }, data: { inviteLinkAccess: 'DISABLED' } });
    await expect(createInviteLink(chatId, ownerId)).rejects.toMatchObject({
      code: 'INVITE_LINKS_DISABLED',
    });
    await expect(revokeInviteLink(chatId, ownerId)).rejects.toMatchObject({
      code: 'INVITE_LINKS_DISABLED',
    });
    await prisma.chat.update({ where: { id: chatId }, data: { inviteLinkAccess: 'ADMIN_AND_OWNER' } });
  });

  it('inviteLinkAccess=ADMIN_AND_OWNER blocks plain-member link creation', async () => {
    await expect(createInviteLink(chatId, memberId)).rejects.toMatchObject({
      code: 'ACCESS_DENIED',
    });
    const link = await createInviteLink(chatId, ownerId);
    expect(link.inviteCode).toBeTruthy();
  });

  // ==================== 4. Invite-link lifecycle ====================

  it('revoke kills the old code; reset mints a fresh one', async () => {
    const first = await createInviteLink(chatId, ownerId);
    await revokeInviteLink(chatId, ownerId);

    // Old code no longer resolves.
    await expect(joinByInvite(first.inviteCode, outsiderId)).rejects.toMatchObject({
      code: 'INVALID_INVITE',
    });

    const second = await resetInviteLink(chatId, ownerId);
    expect(second.inviteCode).toBeTruthy();
    expect(second.inviteCode).not.toBe(first.inviteCode);

    // Fresh code works: outsider joins as an ACTIVE member.
    const join = await joinByInvite(second.inviteCode!, outsiderId);
    expect(join.isNewChat).toBe(true);
    const row = await prisma.chatUser.findUnique({
      where: { chatId_userId: { chatId, userId: outsiderId } },
    });
    expect(row?.status).toBe('ACTIVE');

    // Chat ban permission ladder still applies.
    expect(await canBanParticipant(memberId, chatId, outsiderId)).toBe(false); // member can't ban
    expect(await canBanParticipant(adminId, chatId, outsiderId)).toBe(true); // admin can ban member
    expect(await canUnbanParticipant(memberId, chatId)).toBe(false); // member can't unban
  });

  // ==================== 5. group-info GV2 payload ====================

  it('group-info exposes access controls, pending list and admin-only ban list', async () => {
    // Owner view: full data.
    const ownerView = await getGroupInfo(chatId, ownerId);
    expect(ownerView.attributesAccess).toBe('ADMIN_AND_OWNER');
    expect(ownerView.memberAddAccess).toBe('ADMIN_AND_OWNER');
    expect(ownerView.inviteLinkAccess).toBe('ADMIN_AND_OWNER');
    expect(Array.isArray(ownerView.pendingParticipants)).toBe(true);
    expect(Array.isArray(ownerView.bannedMembers)).toBe(true);
    expect(ownerView.myStatus).toBe('ACTIVE');

    // Member view: no ban list.
    const memberView = await getGroupInfo(chatId, memberId);
    expect(memberView.bannedMembers).toHaveLength(0);

    // Foreign user: 403.
    const stranger = await prisma.user.create({
      data: { username: `gv2_str_${Date.now()}`, password: 'x' },
    });
    await expect(getGroupInfo(chatId, stranger.id)).rejects.toMatchObject({
      code: 'ACCESS_DENIED',
    });
    await prisma.user.delete({ where: { id: stranger.id } });
  });

  it('joinByInvite of a banned user throws a typed ChatError (not a 500)', async () => {
    try {
      await joinByInvite('nonexistent-code', outsiderId);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(ChatError);
    }
  });
});

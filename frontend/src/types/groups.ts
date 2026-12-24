/**
 * Group chat types — participants, group info, creation and invite-link
 * responses. Decomposed from types/index.ts (RULES.md §1.11).
 */

import type { HistoryAccess, UserRole } from './core';

// ==================== GV2 private groups (feature 2026-12-23) ====================

/** Who may edit the group profile (name/description/avatar). */
export type AccessLevel = 'OWNER_ONLY' | 'ADMIN_AND_OWNER' | 'ALL_MEMBERS';

/** Who may operate the invite link; DISABLED kills link joining. */
export type InviteLinkAccess = 'ADMIN_AND_OWNER' | 'ALL_MEMBERS' | 'DISABLED';

/** GV2 member lifecycle: PENDING = invited, awaiting accept. */
export type MemberStatus = 'ACTIVE' | 'PENDING';

// ==================== Group Chat Types ====================

export interface GroupParticipant {
  userId: string;
  username: string;
  displayName?: string | undefined;
  avatar?: string | undefined;
  role: UserRole;
  joinedAt: string;
  status?: 'online' | 'offline' | 'away' | undefined;
  lastSeen?: string | undefined;
  /** GV2 member lifecycle (ACTIVE | PENDING). */
  memberStatus?: MemberStatus | undefined;
}

export interface BannedMember {
  userId: string;
  username: string;
  bannedById: string;
  reason: string | null;
  bannedAt: string;
}

export interface GroupInfo {
  id: string;
  name: string;
  avatar?: string | undefined;
  description?: string | null | undefined;
  isGroup: boolean;
  requireApproval: boolean;
  historyAccess: HistoryAccess;
  createdBy: {
    id: string;
    username: string;
  };
  inviteCode?: string | undefined;
  inviteCodeExpiresAt?: string | undefined;
  participants: GroupParticipant[];
  // ==================== GV2 private groups (feature 2026-12-23) ====================
  attributesAccess?: AccessLevel | undefined;
  memberAddAccess?: AccessLevel | undefined;
  inviteLinkAccess?: InviteLinkAccess | undefined;
  inviteLinkRevokedAt?: string | null | undefined;
  /** My own member status — PENDING invitees see an accept/decline banner. */
  myStatus?: MemberStatus | undefined;
  pendingParticipants?: GroupParticipant[] | undefined;
  /** Admin-only view of the ban list. */
  bannedMembers?: BannedMember[] | undefined;
}

export interface CreateGroupData {
  name: string;
  participants: string[]; // usernames
  requireApproval?: boolean;
  historyAccess?: HistoryAccess;
  /** Avatar system: group avatar as a data-URI. */
  avatar?: string;
}

export interface CreateGroupResponse {
  success: boolean;
  data: {
    chatId: string;
    chatType: 'GROUP';
    name: string;
    participants: {
      userId: string;
      username: string;
      displayName?: string;
      role: UserRole;
      joinedAt: string;
    }[];
  };
  message: string;
}

export interface InviteLinkResponse {
  success: boolean;
  data: {
    chatId: string;
    inviteCode: string;
    expiresAt: string;
    inviteUrl: string;
  };
}

export interface JoinByInviteResponse {
  success: boolean;
  data: {
    chatId: string;
    /** Имя группы — бэкенд отдаёт его только в момент вступления. */
    chatName: string;
    isNewChat: boolean;
    /** Группа с requireApproval: создана заявка, вступление ждёт одобрения. */
    requiresApproval?: boolean;
    message: string;
  };
}

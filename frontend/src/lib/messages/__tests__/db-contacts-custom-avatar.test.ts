/**
 * Custom contact avatars (feature: personal avatar override).
 *
 * Contract under test — the avatar twin of the personal display name:
 *
 *   - `ContactRecord.avatar` is SERVER-owned: profile_update WS events
 *     sync it live (username + avatar, never displayName).
 *   - `ContactRecord.customAvatar` is the contact owner's PERSONAL label:
 *     only an explicit edit writes it; server sync must never touch it;
 *     `null` resets the contact to the server avatar.
 *   - Display resolution: customAvatar || avatar (resolveContactAvatar).
 */

import 'fake-indexeddb/auto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { resolveContactAvatar } from '@/lib/contacts/contacts-utils';
import {
  addContact,
  deleteContact,
  getContact,
  initMessagesDB,
  updateContact,
} from '@/lib/messages/db';

const USER_ID = 'user-custom-avatar';
const SERVER_AVATAR = 'data:image/png;base64,SERVER';
const SERVER_AVATAR_2 = 'data:image/png;base64,SERVER2';
const CUSTOM_AVATAR = 'data:image/webp;base64,CUSTOM';

describe('resolveContactAvatar (display priority)', () => {
  it('prefers the personal override over the server avatar', () => {
    expect(
      resolveContactAvatar({ avatar: SERVER_AVATAR, customAvatar: CUSTOM_AVATAR }),
    ).toBe(CUSTOM_AVATAR);
  });

  it('falls back to the server avatar when no override is set', () => {
    expect(resolveContactAvatar({ avatar: SERVER_AVATAR })).toBe(SERVER_AVATAR);
    expect(resolveContactAvatar({ avatar: SERVER_AVATAR, customAvatar: undefined })).toBe(SERVER_AVATAR);
  });

  it('returns undefined for a contact without any avatar', () => {
    expect(resolveContactAvatar({})).toBeUndefined();
    expect(resolveContactAvatar(null)).toBeUndefined();
    expect(resolveContactAvatar(undefined)).toBeUndefined();
  });
});

describe('updateContact — customAvatar persistence', () => {
  beforeAll(async () => {
    await initMessagesDB();
    await addContact(USER_ID, 'alice', 'Alice', SERVER_AVATAR);
  });

  afterAll(async () => {
    await deleteContact(USER_ID).catch(() => undefined);
  });

  it('stores a personal avatar override without touching the server field', async () => {
    await updateContact(USER_ID, { customAvatar: CUSTOM_AVATAR });

    const stored = await getContact(USER_ID);
    expect(stored?.customAvatar).toBe(CUSTOM_AVATAR);
    expect(stored?.avatar).toBe(SERVER_AVATAR);
  });

  it('server avatar sync (profile_update shape) keeps the personal override', async () => {
    // The exact fields ws-profile-update sends for a contact record:
    // username + avatar only. The override must survive.
    await updateContact(USER_ID, { avatar: SERVER_AVATAR_2 });

    const stored = await getContact(USER_ID);
    expect(stored?.avatar).toBe(SERVER_AVATAR_2);
    expect(stored?.customAvatar).toBe(CUSTOM_AVATAR);
    // Effective display avatar: the override still wins.
    expect(resolveContactAvatar(stored ?? undefined)).toBe(CUSTOM_AVATAR);
  });

  it('null resets the override — the server avatar becomes effective again', async () => {
    await updateContact(USER_ID, { customAvatar: null });

    const stored = await getContact(USER_ID);
    expect(stored?.customAvatar).toBeUndefined();
    expect(resolveContactAvatar(stored ?? undefined)).toBe(SERVER_AVATAR_2);
  });
});

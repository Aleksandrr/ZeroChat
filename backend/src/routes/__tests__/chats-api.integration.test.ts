/**
 * INTEGRATION — chats lifecycle API (private/group/invite/
 * invite) against a real PostgreSQL database via fastify.inject().
 * Extracted from api.integration.test.ts (RULES.md §1.11).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setTestEnv, buildTestApp, registerAndLogin, type TestApp, type TestUser } from './api-test-helpers.js';

setTestEnv();
let app: TestApp;
let alice: TestUser;
let bob: TestUser;

beforeAll(async () => {
  app = await buildTestApp('zerochat_integration_chats');
  alice = await registerAndLogin(app, 'alice_int');
  bob = await registerAndLogin(app, 'bob_int');
});

afterAll(async () => {
  await app.close();
});

let chatId = '';

describe('Chats API', () => {
  it('creates a private chat with Bob', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/chats',
      headers: { authorization: `Bearer ${alice.token}` },
      payload: { contactUsername: 'bob_int' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.success).toBe(true);
    chatId = body.data.chatId;
    expect(body.data.chatType).toBe('PRIVATE');
    expect(body.data.participants.length).toBe(2);
  });

  it('re-creating the private chat returns the same chat (isNew=false)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/chats',
      headers: { authorization: `Bearer ${alice.token}` },
      payload: { contactUsername: 'bob_int' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.chatId).toBe(chatId);
  });

  it('denies chat access to non-participants', async () => {
    // Register an outsider and try to read Alice's chat.
    await app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { username: 'eve_int', password: 'Sup3rSecret!' },
    });
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'eve_int', password: 'Sup3rSecret!' },
    });
    const eveToken = login.json().accessToken;
    const res = await app.inject({
      method: 'GET',
      url: `/api/chats/${chatId}`,
      headers: { authorization: `Bearer ${eveToken}` },
    });
    expect(res.statusCode).toBe(403);
  });

  // F-8 regression (DAST #28-G): a foreign user probing group-info on a
  // PRIVATE chat must get 403 (participation checked BEFORE the isGroup
  // kind check), not 400 "not a group" — otherwise the kind leaks.
  it('group-info on a private chat hides the chat kind from non-participants', async () => {
    const login = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { username: 'eve_int', password: 'Sup3rSecret!' },
    });
    const eveToken = login.json().accessToken;
    const res = await app.inject({
      method: 'GET',
      url: `/api/chats/${chatId}/group-info`,
      headers: { authorization: `Bearer ${eveToken}` },
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('ACCESS_DENIED');
    // A participant of the same private chat sees the kind error (400),
    // not the access error — participation passes, kind check fires.
    const memberRes = await app.inject({
      method: 'GET',
      url: `/api/chats/${chatId}/group-info`,
      headers: { authorization: `Bearer ${alice.token}` },
    });
    expect(memberRes.statusCode).toBe(400);
    expect(memberRes.json().code).toBe('NOT_A_GROUP');
  });

  // F-7 regression (DAST #28-G): sender-key distribution into a foreign
  // chat must be rejected — the distributor must be a participant.


  it('marks chat as read via REST', async () => {
    const res = await app.inject({
      method: 'POST',
      url: `/api/chats/${chatId}/read`,
      headers: { authorization: `Bearer ${bob.token}` },
      payload: {},
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().success).toBe(true);
  });

  it('creates an invite link and joins by code', async () => {
    const create = await app.inject({
      method: 'POST',
      url: '/api/chats/group',
      headers: { authorization: `Bearer ${alice.token}` },
      payload: { name: 'Invite Group', participants: ['bob_int'] },
    });
    const groupId = create.json().data.chatId;
    const invite = await app.inject({
      method: 'POST',
      url: `/api/chats/${groupId}/invite-link`,
      headers: { authorization: `Bearer ${alice.token}` },
      payload: {},
    });
    expect(invite.statusCode).toBe(200);
    const code = invite.json().data.inviteCode;
    expect(code).toBeTruthy();

    // Bob joins via the code (GET /chats/invite/:code).
    const join = await app.inject({
      method: 'GET',
      url: `/api/chats/invite/${code}`,
      headers: { authorization: `Bearer ${bob.token}` },
    });
    expect([200, 201]).toContain(join.statusCode);
    expect(join.json().success).toBe(true);
  });
});

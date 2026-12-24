/**
 * CALLS — system tests for the 1:1 LiveKit signaling path.
 *
 * Regression coverage for the registry split-brain: WS call_offer must
 * register the call in the SHARED call-registry (ws/call-registry.ts)
 * that POST /api/calls/token validates against. Before the unification
 * the WS handlers kept a private map the token route never saw — every
 * 1:1 call 404'd (CALL_NOT_FOUND) right after answer.
 *
 * LiveKit credentials here are syntactic only: minting a room JWT never
 * contacts the SFU, so a fake key/secret exercises the full route logic.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  api,
  publishDummyKeys,
  registerUser,
  spawnServer,
  type SpawnedServer,
} from '../helpers/server';
import { openSocket, waitForMessage } from '../helpers/ws';

let server: SpawnedServer;
let alice: Awaited<ReturnType<typeof registerUser>>;
let bob: Awaited<ReturnType<typeof registerUser>>;
let chatId = '';
const CALL_ID = 'caa11111-2222-3333-4444-555566667777';

let wsAlice: WebSocket | null = null;
let wsBob: WebSocket | null = null;

beforeAll(async () => {
  server = await spawnServer({
    dbName: 'zerochat_calls_sys',
    port: 3106,
    env: {
      LIVEKIT_API_KEY: 'sys-test-key',
      LIVEKIT_API_SECRET: 'sys-test-secret-0123456789abcdef',
      LIVEKIT_URL: 'ws://127.0.0.1:17880',
    },
  });
  alice = await registerUser(server.baseUrl, 'calls_alice');
  bob = await registerUser(server.baseUrl, 'calls_bob');
  await publishDummyKeys(server.baseUrl, alice.accessToken);
  await publishDummyKeys(server.baseUrl, bob.accessToken);

  const chat = await api('POST', `${server.baseUrl}/api/chats`, alice.accessToken, {
    contactUsername: 'calls_bob',
  });
  chatId = chat.body.data.chatId;
  expect(chatId).toBeTruthy();

  wsAlice = await openSocket(server.wsUrl, alice.accessToken);
  await waitForMessage(wsAlice, (m: any) => m.type === 'handshake_ack', 15000);
  wsBob = await openSocket(server.wsUrl, bob.accessToken);
  await waitForMessage(wsBob, (m: any) => m.type === 'handshake_ack', 15000);
});

afterAll(async () => {
  wsAlice?.close();
  wsBob?.close();
  await server.kill();
});

describe('1:1 call → LiveKit token (registry unification)', () => {
  it('call_offer over WS makes the token route accept the caller', async () => {
    const offer = waitForMessage(
      wsBob!,
      (m: any) => m.type === 'call_offer' && m.payload.callId === CALL_ID,
      15000,
    );
    wsAlice!.send(JSON.stringify({
      type: 'call_offer',
      payload: {
        callId: CALL_ID,
        callerId: alice.userId,
        recipientId: bob.userId,
        callerName: 'Alice',
        callType: 'audio',
        chatId,
      },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    }));
    await offer; // Bob's client rang

    // THE SPLIT-BRAIN REGRESSION: the token must be minted for a call
    // registered through the REAL path (WS call_offer), not by direct
    // registry seeding as the integration suite does.
    const res = await api(
      'POST',
      `${server.baseUrl}/api/calls/token`,
      alice.accessToken,
      { callId: CALL_ID },
    );
    expect(res.status).toBe(200);
    expect(res.body.data.token).toBeTruthy();
    expect(res.body.data.roomName).toBe(`call_${CALL_ID.replace(/-/g, '')}`);
    expect(res.body.data.identity).toContain(alice.userId);
  });

  it('call_answer relays to the caller; the recipient can also mint a token', async () => {
    const answer = waitForMessage(
      wsAlice!,
      (m: any) => m.type === 'call_answer' && m.payload.callId === CALL_ID,
      15000,
    );
    wsBob!.send(JSON.stringify({
      type: 'call_answer',
      payload: { callId: CALL_ID, callerId: alice.userId },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    }));
    await answer;

    const res = await api(
      'POST',
      `${server.baseUrl}/api/calls/token`,
      bob.accessToken,
      { callId: CALL_ID },
    );
    expect(res.status).toBe(200);
    expect(res.body.data.token).toBeTruthy();
    expect(res.body.data.identity).toContain(bob.userId);
  });

  it('call_end clears the registry → later token requests 404', async () => {
    wsAlice!.send(JSON.stringify({
      type: 'call_end',
      payload: { callId: CALL_ID, reason: 'ended' },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    }));
    await waitForMessage(
      wsBob!,
      (m: any) => m.type === 'call_end' && m.payload.callId === CALL_ID,
      15000,
    );

    const res = await api(
      'POST',
      `${server.baseUrl}/api/calls/token`,
      alice.accessToken,
      { callId: CALL_ID },
    );
    expect(res.status).toBe(404);
  });
});

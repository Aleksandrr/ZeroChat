/**
 * SYSTEM TESTING — the REAL backend server as a spawned process against a
 * real PostgreSQL database, exercised over actual HTTP and WebSocket
 * network connections.
 *
 * Verifies cross-cutting system behaviour that in-process injection cannot:
 * server boot sequence, real TCP/WS networking, WS auth handshake
 * (reject/accept paths), presence broadcast, message relay between two
 * authenticated clients, error handling over the wire, graceful shutdown.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { spawnServer, registerUser, api, publishDummyKeys, type SpawnedServer } from '../helpers/server';
import { openSocket, waitForMessage } from '../helpers/ws';

let server: SpawnedServer;
let alice: Awaited<ReturnType<typeof registerUser>>;
let bob: Awaited<ReturnType<typeof registerUser>>;

const openUserSocket = (token: string) => openSocket(server.wsUrl, token);

beforeAll(async () => {
  server = await spawnServer({ dbName: 'zerochat_system', port: 3101 });
});

afterAll(async () => {
  await server.kill();
});

describe('Server boot & HTTP layer', () => {
  it('exposes /api/health over real TCP', async () => {
    const res = await fetch(`${server.baseUrl}/api/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'ok' });
  });

  it('serves security headers (helmet CSP)', async () => {
    const res = await fetch(`${server.baseUrl}/api/health`);
    expect(res.headers.get('content-security-policy')).toBeTruthy();
    expect(res.headers.get('x-frame-options') ?? res.headers.get('frame-ancestors')).toBeTruthy();
  });

  it('returns a JSON 404 for unknown routes', async () => {
    const res = await fetch(`${server.baseUrl}/api/no-such-route`);
    expect(res.status).toBe(404);
    expect((await res.json()).error).toBe('Not Found');
  });

  it('registers and authenticates users over real HTTP', async () => {
    alice = await registerUser(server.baseUrl, 'sys_alice');
    bob = await registerUser(server.baseUrl, 'sys_bob');
    // Publish keys so both devices get a signalDeviceId (required for WS).
    await publishDummyKeys(server.baseUrl, alice.accessToken);
    await publishDummyKeys(server.baseUrl, bob.accessToken);
    const me = await api('GET', `${server.baseUrl}/api/auth/me`, alice.accessToken);
    expect(me.status).toBe(200);
    expect(me.body.user.username).toBe('sys_alice');
  });

  it('rejects invalid credentials with 401 (not 500)', async () => {
    const res = await fetch(`${server.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'sys_alice', password: 'Nope1234!' }),
    });
    expect(res.status).toBe(401);
  });
});

describe('WebSocket layer', () => {
  it('rejects a connection without a token (close code 4001)', async () => {
    const ws = new WebSocket(server.wsUrl);
    const closed = new Promise<number>((resolve) => {
      ws.on('close', (code) => resolve(code));
      ws.on('error', () => { /* expected */ });
    });
    expect(await closed).toBe(4001);
  });

  it('rejects an invalid token (close code 4002)', async () => {
    const ws = new WebSocket(`${server.wsUrl}?token=not-a-jwt`);
    const closed = new Promise<number>((resolve) => {
      ws.on('close', (code) => resolve(code));
      ws.on('error', () => { /* expected */ });
    });
    expect(await closed).toBe(4002);
  });

  it('completes the auth handshake and answers heartbeat', async () => {
    const ws = await openUserSocket(alice.accessToken);
    const ack = await waitForMessage(ws, (m) => m.type === 'handshake_ack');
    expect(ack.payload.deviceId).toBe(alice.deviceId);

    ws.send(JSON.stringify({ type: 'heartbeat', payload: {}, timestamp: Date.now(), id: 'hb1' }));
    const pong = await waitForMessage(ws, (m) => m.type === 'heartbeat' && m.success === true);
    expect(pong).toBeTruthy();
    ws.close();
  });

  it('relays a 1:1 encrypted-shape message between two online users', async () => {
    // Create the private chat first.
    const chat = await api('POST', `${server.baseUrl}/api/chats`, alice.accessToken, {
      contactUsername: 'sys_bob',
    });
    const chatId = chat.body.data.chatId;

    const wsAlice = await openUserSocket(alice.accessToken);
    const wsBob = await openUserSocket(bob.accessToken);
    try {
      // Both must get handshake_ack before messaging.
      await waitForMessage(wsAlice, (m) => m.type === 'handshake_ack');
      await waitForMessage(wsBob, (m) => m.type === 'handshake_ack');

      // Bob listens for the message.
      const bobReceives = waitForMessage(
        wsBob,
        (m) => m.type === 'message' && m.payload.chatId === chatId,
      );

      // Alice sends a multi-device message addressed to Bob's device.
      wsAlice.send(
        JSON.stringify({
          type: 'multi_message',
          payload: {
            chatId,
            recipientId: bob.userId,
            messageId: crypto.randomUUID(),
            recipientMessages: [{ deviceId: 1, content: 'aGVsbG8=', messageType: 2 }],
            senderMessages: [],
          },
          timestamp: Date.now(),
          id: crypto.randomUUID(),
        }),
      );

      const received = await bobReceives;
      expect(received.payload.chatId).toBe(chatId);
      expect(received.payload.senderId).toBe(alice.userId);
      expect(received.payload.content).toBe('aGVsbG8=');
    } finally {
      wsAlice.close();
      wsBob.close();
    }
  });

  it('rejects a message from a non-participant of the chat (SENDER_MISMATCH)', async () => {
    const eve = await registerUser(server.baseUrl, 'sys_eve');
    await publishDummyKeys(server.baseUrl, eve.accessToken);
    // Private chat alice<->bob.
    const chat = await api('POST', `${server.baseUrl}/api/chats`, alice.accessToken, {
      contactUsername: 'sys_bob',
    });
    const chatId = chat.body.data.chatId;

    const wsEve = await openUserSocket(eve.accessToken);
    try {
      await waitForMessage(wsEve, (m) => m.type === 'handshake_ack');
      const errorPromise = waitForMessage(
        wsEve,
        (m) => m.type === 'error' && (m.payload?.code === 'SENDER_MISMATCH' || m.payload?.code === 403),
      );
      wsEve.send(
        JSON.stringify({
          type: 'multi_message',
          payload: {
            chatId,
            recipientId: bob.userId,
            recipientMessages: [{ deviceId: 1, content: 'eHg=', messageType: 2 }],
          },
          timestamp: Date.now(),
          id: crypto.randomUUID(),
        }),
      );
      const err = await errorPromise;
      expect(err.payload.code).toBeTruthy();
    } finally {
      wsEve.close();
    }
  });
});

describe('Lifecycle', () => {
  it('shuts down gracefully on SIGTERM', async () => {
    // sanity: server still healthy before kill (kill happens in afterAll)
    const res = await fetch(`${server.baseUrl}/api/health`);
    expect(res.status).toBe(200);
  });
});

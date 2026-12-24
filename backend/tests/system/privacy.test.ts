/**
 * PRIVACY & SESSIONS — system tests for the server-enforced privacy flags
 * (readReceipts / showOnlineStatus) and the enriched active-sessions API.
 *
 * Server-side enforcement model (Telegram-style symmetry):
 *   - readReceipts=false  → mark_read does NOT notify message authors, and
 *     users with the flag off are not notified when others read THEIR
 *     messages (the double-check stops flowing in both directions).
 *   - showOnlineStatus=false → presence broadcasts for this user are
 *     suppressed entirely, and (symmetrically) they don't receive others'
 *     presence.
 *
 * Sessions: GET /api/auth/sessions returns refresh-token sessions enriched
 * with device info + an isCurrent marker; DELETE /api/auth/sessions/:id
 * revokes one (IDOR-checked).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RawData } from 'ws';
import WebSocket from 'ws';
import {
  api,
  loginUser,
  publishDummyKeys,
  registerUser,
  spawnServer,
  type SpawnedServer,
} from '../helpers/server';

let server: SpawnedServer;
let alice: Awaited<ReturnType<typeof registerUser>>;
let bob: Awaited<ReturnType<typeof registerUser>>;
let chatId = '';

// ==================== WebSocket helpers ====================

function waitForMessage(
  ws: WebSocket,
  predicate: (msg: any) => boolean,
  // 15s: the FIRST test in a block pays the cold-start cost (two fresh WS
  // handshakes + offline queue flush) while the rest of the suite hammers
  // the shared PG in parallel — 8s flakes under full-suite load (verified:
  // the same case passes standalone in <2s).
  timeoutMs = 15000,
  label = 'message',
): Promise<any> {
  return new Promise((resolve, reject) => {
    const done = (fn: () => void) => {
      clearTimeout(timer);
      ws.off('message', onMessage);
      ws.off('close', onClose);
      ws.off('error', onError);
      fn();
    };
    const timer = setTimeout(
      () => done(() => reject(new Error(`Timed out waiting for WS ${label}`))),
      timeoutMs,
    );
    const onMessage = (raw: RawData) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (predicate(msg)) {
          done(() => resolve(msg));
        }
      } catch { /* ignore */ }
    };
    // A closed socket can never produce the message — fail fast instead
    // of burning the full timeout (turns "which wait hung?" into a label).
    const onClose = () => done(() => reject(new Error(`Socket closed while waiting for WS ${label}`)));
    const onError = (err: Error) => done(() => reject(err));
    ws.on('message', onMessage);
    ws.on('close', onClose);
    ws.on('error', onError);
  });
}

/** Resolves with true if a matching message arrives within `ms` milliseconds. */
function messageArrived(ws: WebSocket, predicate: (msg: any) => boolean, ms: number): Promise<boolean> {
  return new Promise((resolve) => {
    let arrived = false;
    const onMessage = (raw: RawData) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (predicate(msg)) {
          arrived = true;
          cleanup();
        }
      } catch { /* ignore */ }
    };
    const timer = setTimeout(cleanup, ms);
    function cleanup() {
      clearTimeout(timer);
      ws.off('message', onMessage);
      resolve(arrived);
    }
    ws.on('message', onMessage);
  });
}

function openSocket(token: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${server.wsUrl}?token=${encodeURIComponent(token)}`);
    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
    setTimeout(() => reject(new Error('WS connect timeout')), 10000);
  });
}

/** Alice → Bob encrypted-shape message (server stores the Message row). */
function sendMessageFromAlice(messageId: string): void {
  // Uses the module-level wsAlice bound in the read-receipts describe block.
  wsAlice!.send(JSON.stringify({
    type: 'multi_message',
    payload: {
      chatId,
      recipientId: bob.userId,
      messageId,
      recipientMessages: [{ deviceId: 1, content: 'cHJpdmFjeQ==', messageType: 2 }],
      senderMessages: [],
    },
    timestamp: Date.now(),
    id: crypto.randomUUID(),
  }));
}

let wsAlice: WebSocket | null = null;
let wsBob: WebSocket | null = null;

beforeAll(async () => {
  server = await spawnServer({ dbName: 'zerochat_privacy', port: 3104 });
});

afterAll(async () => {
  wsAlice?.close();
  wsBob?.close();
  await server.kill();
});

// ==================== Privacy flags (REST) ====================

describe('Privacy flags — REST', () => {
  it('registers users with privacy flags defaulting to true (via /auth/me)', async () => {
    alice = await registerUser(server.baseUrl, 'priv_alice');
    bob = await registerUser(server.baseUrl, 'priv_bob');
    const me = await api('GET', `${server.baseUrl}/api/auth/me`, alice.accessToken);
    expect(me.status).toBe(200);
    expect(me.body.user.showOnlineStatus).toBe(true);
    expect(me.body.user.readReceipts).toBe(true);
  });

  it('login response includes privacy flags', async () => {
    const res = await fetch(`${server.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'priv_alice', password: 'Sup3rSecret!' }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.user.showOnlineStatus).toBe(true);
    expect(body.user.readReceipts).toBe(true);
  });

  it('PATCH /users/me updates privacy flags without touching the profile', async () => {
    const res = await api('PATCH', `${server.baseUrl}/api/users/me`, bob.accessToken, {
      readReceipts: false,
    });
    expect(res.status).toBe(200);
    expect(res.body.data.readReceipts).toBe(false);
    expect(res.body.data.showOnlineStatus).toBe(true);
    expect(res.body.data.username).toBe('priv_bob');

    const me = await api('GET', `${server.baseUrl}/api/auth/me`, bob.accessToken);
    expect(me.body.user.readReceipts).toBe(false);

    // Restore for the flag-off scenarios below.
    const restore = await api('PATCH', `${server.baseUrl}/api/users/me`, bob.accessToken, {
      readReceipts: true,
    });
    expect(restore.status).toBe(200);
    expect(restore.body.data.readReceipts).toBe(true);
  });

  it('rejects non-boolean privacy flags with 400', async () => {
    const res = await api('PATCH', `${server.baseUrl}/api/users/me`, alice.accessToken, {
      readReceipts: 'yes',
    });
    expect(res.status).toBe(400);
  });

  it('rejects an empty PATCH body with 400', async () => {
    const res = await api('PATCH', `${server.baseUrl}/api/users/me`, alice.accessToken, {});
    expect(res.status).toBe(400);
  });
});

// ==================== Sessions ====================

describe('Sessions — enriched list + single revoke', () => {
  it('lists sessions with device info and the current marker', async () => {
    // Second session from another "device".
    const second = await loginUser(server.baseUrl, 'priv_alice', 'Sup3rSecret!', 'priv-alice-device-2');

    const res = await api('GET', `${server.baseUrl}/api/auth/sessions`, alice.accessToken);
    expect(res.status).toBe(200);

    const sessions = res.body.sessions as Array<{
      id: string; deviceId: string | null; deviceName: string | null;
      deviceType: string | null; lastSeen: string | null; isCurrent: boolean;
    }>;
    expect(sessions.length).toBeGreaterThanOrEqual(2);

    const current = sessions.find(s => s.deviceId === alice.deviceId);
    expect(current).toBeDefined();
    expect(current!.isCurrent).toBe(true);
    expect(current!.deviceName).toBeTruthy();

    const other = sessions.find(s => s.deviceId === second.deviceId);
    expect(other).toBeDefined();
    expect(other!.isCurrent).toBe(false);
  });

  it('revokes a single session; other sessions keep working', async () => {
    const second = await loginUser(server.baseUrl, 'priv_alice', 'Sup3rSecret!', 'priv-alice-device-3');

    const before = await api('GET', `${server.baseUrl}/api/auth/sessions`, alice.accessToken);
    const target = (before.body.sessions as Array<{ id: string; deviceId: string | null }>)
      .find(s => s.deviceId === second.deviceId);
    expect(target).toBeDefined();

    // Raw fetch (no Content-Type header): fastify rejects a bodyless
    // DELETE that advertises Content-Type: application/json with 400.
    const revoke = await fetch(`${server.baseUrl}/api/auth/sessions/${target!.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${alice.accessToken}` },
    });
    expect(revoke.status).toBe(200);

    const after = await api('GET', `${server.baseUrl}/api/auth/sessions`, alice.accessToken);
    const ids = (after.body.sessions as Array<{ id: string }>).map(s => s.id);
    expect(ids).not.toContain(target!.id);

    // The primary session still authenticates.
    const me = await api('GET', `${server.baseUrl}/api/auth/me`, alice.accessToken);
    expect(me.status).toBe(200);
  });

  it('blocks revoking another user\'s session (IDOR → 404)', async () => {
    const mine = await api('GET', `${server.baseUrl}/api/auth/sessions`, alice.accessToken);
    const target = (mine.body.sessions as Array<{ id: string }>)[0]!;

    const res = await fetch(`${server.baseUrl}/api/auth/sessions/${target.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${bob.accessToken}` },
    });
    expect(res.status).toBe(404);
  });
});

// ==================== Read receipts gating (WS) ====================

describe('Read receipts — server-side gating (WS)', () => {
  beforeAll(async () => {
    // Devices need published keys before opening a WS connection.
    await publishDummyKeys(server.baseUrl, alice.accessToken);
    await publishDummyKeys(server.baseUrl, bob.accessToken);

    const chat = await api('POST', `${server.baseUrl}/api/chats`, alice.accessToken, {
      contactUsername: 'priv_bob',
    });
    chatId = chat.body.data.chatId;
    expect(chatId).toBeTruthy();
  });

  beforeEach(async () => {
    wsAlice?.close();
    wsBob?.close();
    // RACE FIX: подвешивать ожидание handshake_ack нужно СРАЗУ после
    // каждого open. Прежний паттерн (open оба → ждать оба) ронял ack
    // Боба, если сервер обслужил его подключение раньше алисиного:
    // событие 'message' без слушателя теряется безвозвратно.
    wsAlice = await openSocket(alice.accessToken);
    const aliceAck = waitForMessage(wsAlice, (m) => m.type === 'handshake_ack', 15000, 'handshake_ack (Alice)');
    wsBob = await openSocket(bob.accessToken);
    const bobAck = waitForMessage(wsBob, (m) => m.type === 'handshake_ack', 15000, 'handshake_ack (Bob)');
    await aliceAck;
    await bobAck;
  });

  afterEach(() => {
    wsAlice?.close();
    wsAlice = null;
    wsBob?.close();
    wsBob = null;
  });

  /**
   * The read-receipt path only has something to gate when the server has
   * persisted Message rows — online-relayed messages are NOT stored (E2EE:
   * the server only queues ciphertext for offline delivery). So this helper
   * routes the message through the offline queue:
   *
   *   1. Bob goes offline.
   *   2. Alice sends a message → the server persists it as pending.
   *   3. Bob reconnects, sends 'ready' → pending messages are flushed.
   *   4. Bob marks the chat as read.
   *
   * Returns Bob's read_ack payload so callers can assert `markedCount >= 1`
   * (proving the gating decision had real messages behind it).
   */
  async function deliverOfflineMessageAndMarkRead(): Promise<{ markedCount: number }> {
    // Deterministic "server sees Bob as offline". A fixed 400 ms sleep
    // raced with the server's close processing under full-suite load:
    // Bob's dead client could still sit in the manager map, the
    // multi_message handler would "deliver" to the zombie socket
    // (send() → true into the OS buffer) and skip the offline persist —
    // the message was lost forever and the test timed out (15 s). The
    // presence-offline broadcast fires only AFTER removeClient(), so
    // waiting for it guarantees the manager no longer holds Bob.
    // Drain first: a slow offline broadcast from a PREVIOUS test must
    // not satisfy this wait (it would prove the wrong disconnect).
    while (
      await messageArrived(
        wsAlice!,
        (m) => m.type === 'presence' && m.payload.userId === bob.userId,
        300,
      )
    ) {
      /* consume stale presence; wait for a quiet window */
    }
    const bobWentOffline = waitForMessage(
      wsAlice!,
      (m) => m.type === 'presence' && m.payload.userId === bob.userId && m.payload.status === 'offline',
      15000,
      'presence-offline (Bob)',
    );
    wsBob!.close();
    await bobWentOffline;

    sendMessageFromAlice(crypto.randomUUID());
    // Give the server a moment to persist the pending message row.
    await new Promise(r => setTimeout(r, 800));

    wsBob = await openSocket(bob.accessToken);
    await waitForMessage(wsBob, (m) => m.type === 'handshake_ack', 15000, 'handshake_ack (Bob reconnect)');
    // Flush pending rows. 'ready' is one-shot per quiet connection and the
    // persist can land after the first flush under full-suite PG load, so
    // retry until the message actually arrives.
    const deadline = Date.now() + 15_000;
    let flushed = false;
    while (!flushed && Date.now() < deadline) {
      wsBob!.send(JSON.stringify({
        type: 'ready',
        payload: {},
        timestamp: Date.now(),
        id: crypto.randomUUID(),
      }));
      flushed = await messageArrived(
        wsBob!,
        (m) => m.type === 'message' && m.payload.chatId === chatId,
        1_000,
      );
    }
    if (!flushed) {
      throw new Error('pending message did not flush after ready retries');
    }

    wsBob!.send(JSON.stringify({
      type: 'mark_read',
      payload: { chatId },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    }));
    const ack = await waitForMessage(
      wsBob!,
      (m) => m.type === 'read_ack' && m.payload.chatId === chatId,
      15000,
      'read_ack (Bob)',
    );
    return { markedCount: ack.payload.markedCount as number };
  }

  it('positive control: author receives the read event when both flags are on', async () => {
    const aliceGetsRead = waitForMessage(
      wsAlice!,
      (m) => m.type === 'read' && m.payload.chatId === chatId,
      15000,
      'read event (Alice, positive control)',
    );
    const ack = await deliverOfflineMessageAndMarkRead();
    expect(ack.markedCount).toBeGreaterThanOrEqual(1);

    const read = await aliceGetsRead;
    expect(read.payload.readBy).toBe(bob.userId);
  });

  it('reader opted out (readReceipts=false) → author is NOT notified', async () => {
    await api('PATCH', `${server.baseUrl}/api/users/me`, bob.accessToken, { readReceipts: false });

    const ack = await deliverOfflineMessageAndMarkRead();
    expect(ack.markedCount).toBeGreaterThanOrEqual(1); // Bob really read messages…

    // …but Alice must NOT receive a read event.
    const leaked = await messageArrived(
      wsAlice!,
      (m) => m.type === 'read' && m.payload.chatId === chatId,
      900,
    );
    expect(leaked).toBe(false);

    await api('PATCH', `${server.baseUrl}/api/users/me`, bob.accessToken, { readReceipts: true });
  });

  it('symmetry: author opted out → author is NOT notified about reads', async () => {
    await api('PATCH', `${server.baseUrl}/api/users/me`, alice.accessToken, { readReceipts: false });

    const ack = await deliverOfflineMessageAndMarkRead();
    expect(ack.markedCount).toBeGreaterThanOrEqual(1);

    const leaked = await messageArrived(
      wsAlice!,
      (m) => m.type === 'read' && m.payload.chatId === chatId,
      900,
    );
    expect(leaked).toBe(false);

    await api('PATCH', `${server.baseUrl}/api/users/me`, alice.accessToken, { readReceipts: true });
  });

  it('re-enabled: read events flow again', async () => {
    const aliceGetsRead = waitForMessage(
      wsAlice!,
      (m) => m.type === 'read' && m.payload.chatId === chatId,
    );
    const ack = await deliverOfflineMessageAndMarkRead();
    expect(ack.markedCount).toBeGreaterThanOrEqual(1);
    await aliceGetsRead;
  });
});

// ==================== Presence gating (WS) ====================

describe('Presence — server-side gating (WS)', () => {
  afterEach(() => {
    wsAlice?.close();
    wsAlice = null;
    wsBob?.close();
    wsBob = null;
  });

  it('positive control: contact sees online/offline presence', async () => {
    wsAlice = await openSocket(alice.accessToken);
    const ackA = waitForMessage(wsAlice, (m) => m.type === 'handshake_ack', 15000, 'handshake_ack (Alice, presence)');
    wsBob = await openSocket(bob.accessToken);
    const ackB = waitForMessage(wsBob, (m) => m.type === 'handshake_ack', 15000, 'handshake_ack (Bob, presence)');
    await ackA;
    await ackB;

    // Alice must have seen Bob come online.
    const online = await waitForMessage(
      wsAlice,
      (m) => m.type === 'presence' && m.payload.userId === bob.userId && m.payload.status === 'online',
    );
    expect(online).toBeTruthy();
  });

  it('hidden user (showOnlineStatus=false): nobody sees their presence', async () => {
    await api('PATCH', `${server.baseUrl}/api/users/me`, bob.accessToken, { showOnlineStatus: false });

    wsAlice = await openSocket(alice.accessToken);
    const ackA = waitForMessage(wsAlice, (m) => m.type === 'handshake_ack', 15000, 'handshake_ack (Alice, hidden)');
    wsBob = await openSocket(bob.accessToken);
    const ackB = waitForMessage(wsBob, (m) => m.type === 'handshake_ack', 15000, 'handshake_ack (Bob, hidden)');
    await ackA;
    await ackB;

    // Reconnect Bob to trigger fresh online/offline broadcasts.
    wsBob.close();
    await new Promise(r => setTimeout(r, 300));
    wsBob = await openSocket(bob.accessToken);
    await waitForMessage(wsBob, (m) => m.type === 'handshake_ack', 15000, 'handshake_ack (Bob reconnect, hidden)');

    const leaked = await messageArrived(
      wsAlice,
      (m) => m.type === 'presence' && m.payload.userId === bob.userId,
      900,
    );
    expect(leaked).toBe(false);

    await api('PATCH', `${server.baseUrl}/api/users/me`, bob.accessToken, { showOnlineStatus: true });
  });

  it('symmetry: hidden user does not see others\' presence', async () => {
    await api('PATCH', `${server.baseUrl}/api/users/me`, bob.accessToken, { showOnlineStatus: false });

    wsBob = await openSocket(bob.accessToken);
    await waitForMessage(wsBob, (m) => m.type === 'handshake_ack', 15000, 'handshake_ack (Bob, symmetry)');
    // Alice connects AFTER Bob is hidden — her presence must not reach him.
    wsAlice = await openSocket(alice.accessToken);
    await waitForMessage(wsAlice, (m) => m.type === 'handshake_ack', 15000, 'handshake_ack (Alice, symmetry)');
    await new Promise(r => setTimeout(r, 300));

    const leaked = await messageArrived(
      wsBob,
      (m) => m.type === 'presence' && m.payload.userId === alice.userId,
      900,
    );
    expect(leaked).toBe(false);

    await api('PATCH', `${server.baseUrl}/api/users/me`, bob.accessToken, { showOnlineStatus: true });
  });

  it('re-enabled: presence broadcasts resume', async () => {
    wsAlice = await openSocket(alice.accessToken);
    const ackA = waitForMessage(wsAlice, (m) => m.type === 'handshake_ack', 15000, 'handshake_ack (Alice, re-enabled)');
    wsBob = await openSocket(bob.accessToken);
    const ackB = waitForMessage(wsBob, (m) => m.type === 'handshake_ack', 15000, 'handshake_ack (Bob, re-enabled)');
    await ackA;
    await ackB;

    const online = await waitForMessage(
      wsAlice,
      (m) => m.type === 'presence' && m.payload.userId === bob.userId && m.payload.status === 'online',
    );
    expect(online).toBeTruthy();
  });
});

// ==================== Presence — REST serializers + typing gate ====================

/**
 * REST presence gating (feature: privacy): showOnlineStatus=false must
 * hold on every surface, not just WS broadcasts. Hidden users are
 * indistinguishable from offline in search, user profile, chat list and
 * chat detail (status → "offline", lastSeen → null), and their typing
 * indicator is suppressed (Telegram semantics: hiding presence hides
 * the "typing…" activity signal too).
 */
describe('Presence — REST serializers + typing gate', () => {
  afterEach(() => {
    wsAlice?.close();
    wsAlice = null;
    wsBob?.close();
    wsBob = null;
  });

  it('hidden user reads as offline in profile, search, chat list and chat detail', async () => {
    // Bob goes genuinely ONLINE first (WS connect flips the DB status).
    wsBob = await openSocket(bob.accessToken);
    await waitForMessage(wsBob, (m) => m.type === 'handshake_ack', 15000, 'handshake_ack (Bob, REST gating)');

    // Sanity: while visible, Alice sees the real status.
    const before = await api('GET', `${server.baseUrl}/api/users/${bob.userId}`, alice.accessToken);
    expect(before.status).toBe(200);
    expect(before.body.data.status).toBe('online');

    // Hide. The DB row still says ONLINE — only the flag gates the output.
    await api('PATCH', `${server.baseUrl}/api/users/me`, bob.accessToken, { showOnlineStatus: false });

    // Profile endpoint
    const profile = await api('GET', `${server.baseUrl}/api/users/${bob.userId}`, alice.accessToken);
    expect(profile.status).toBe(200);
    expect(profile.body.data.status).toBe('offline');

    // Search endpoint
    const search = await api(
      'GET',
      `${server.baseUrl}/api/users/search?query=priv_bob&limit=50`,
      alice.accessToken,
    );
    expect(search.status).toBe(200);
    const hit = (search.body.data as Array<{ id: string; status: string }>)
      .find((u) => u.id === bob.userId);
    expect(hit).toBeDefined();
    expect(hit!.status).toBe('offline');

    // Chat list (otherParticipant serializer)
    const chats = await api('GET', `${server.baseUrl}/api/chats`, alice.accessToken);
    expect(chats.status).toBe(200);
    const priv = (chats.body.data as Array<{
      id: string;
      otherParticipant: { userId: string; status: string; lastSeen: string | null } | null;
    }>).find((c) => c.id === chatId);
    expect(priv).toBeDefined();
    expect(priv!.otherParticipant).not.toBeNull();
    expect(priv!.otherParticipant!.status).toBe('offline');
    expect(priv!.otherParticipant!.lastSeen).toBeNull();

    // Chat detail (participants serializer)
    const detail = await api('GET', `${server.baseUrl}/api/chats/${chatId}`, alice.accessToken);
    expect(detail.status).toBe(200);
    const bobP = (detail.body.data.participants as Array<{
      userId: string; status: string; lastSeen: string | null;
    }>).find((p) => p.userId === bob.userId);
    expect(bobP).toBeDefined();
    expect(bobP!.status).toBe('offline');
    expect(bobP!.lastSeen).toBeNull();

    // Restore for the tests below.
    await api('PATCH', `${server.baseUrl}/api/users/me`, bob.accessToken, { showOnlineStatus: true });
  });

  it('visible user: the real status flows through REST (control)', async () => {
    wsBob = await openSocket(bob.accessToken);
    await waitForMessage(wsBob, (m) => m.type === 'handshake_ack', 15000, 'handshake_ack (Bob, REST control)');

    const profile = await api('GET', `${server.baseUrl}/api/users/${bob.userId}`, alice.accessToken);
    expect(profile.status).toBe(200);
    expect(profile.body.data.status).toBe('online');
  });

  it('typing is relayed for visible users and suppressed for hidden ones', async () => {
    wsAlice = await openSocket(alice.accessToken);
    await waitForMessage(wsAlice, (m) => m.type === 'handshake_ack', 15000, 'handshake_ack (Alice, typing gate)');
    wsBob = await openSocket(bob.accessToken);
    await waitForMessage(wsBob, (m) => m.type === 'handshake_ack', 15000, 'handshake_ack (Bob, typing gate)');

    // Positive control: visible Bob's typing reaches Alice.
    wsBob!.send(JSON.stringify({
      type: 'typing',
      payload: { chatId, isTyping: true },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    }));
    const got = await waitForMessage(
      wsAlice,
      (m) => m.type === 'typing' && m.payload.userId === bob.userId,
      15000,
      'typing relayed (visible)',
    );
    expect(got).toBeTruthy();

    // Hide Bob → typing must NOT reach Alice anymore.
    await api('PATCH', `${server.baseUrl}/api/users/me`, bob.accessToken, { showOnlineStatus: false });
    wsBob!.send(JSON.stringify({
      type: 'typing',
      payload: { chatId, isTyping: true },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    }));
    const leaked = await messageArrived(
      wsAlice,
      (m) => m.type === 'typing' && m.payload.userId === bob.userId,
      900,
    );
    expect(leaked).toBe(false);

    await api('PATCH', `${server.baseUrl}/api/users/me`, bob.accessToken, { showOnlineStatus: true });
  });
});

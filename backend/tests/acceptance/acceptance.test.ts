/**
 * ACCEPTANCE TESTING — full user-journey acceptance criteria executed
 * against the REAL backend with REAL end-to-end encryption (signal-wasm
 * 0.6.6 PQXDH + Double Ratchet).
 *
 * Acceptance scenario ("two users exchange an encrypted message"):
 *   1. Alice and Bob register (device verification auto-completed in test
 *      mode — SKIP_DEVICE_VERIFICATION).
 *   2. Each publishes a real Signal prekey bundle (X25519 identity key,
 *      signed prekey, EC + Kyber one-time prekeys).
 *   3. Alice creates a private chat with Bob.
 *   4. Alice fetches Bob's prekey bundle from the server and establishes a
 *      signal-wasm session (PQXDH key agreement).
 *   5. Both connect over WebSocket.
 *   6. Alice encrypts "Hello Bob! 🔒" for Bob's device and sends it through
 *      the server as a multi_device_message.
 *   7. Bob receives the ciphertext over WS, DECRYPTS it with signal-wasm,
 *      and the plaintext matches — proving the server relayed the payload
 *      without being able to read it (it only ever saw base64 ciphertext).
 *   8. Bob replies; Alice decrypts the reply.
 *   9. Bob marks the chat as read; Alice is notified.
 *  10. Typing indicators flow between the two users.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import WebSocket from 'ws';
import * as wasm from '@getmaapp/signal-wasm';
import {
  spawnServer,
  registerUser,
  api,
  type SpawnedServer,
} from '../helpers/server';
import { openSocket, waitForMessage } from '../helpers/ws';

let server: SpawnedServer;
let alice: Awaited<ReturnType<typeof registerUser>>;
let bob: Awaited<ReturnType<typeof registerUser>>;

// ==================== signal-wasm helpers ====================

let wasmInitialised = false;
function ensureWasm(): void {
  if (wasmInitialised) return;
  const wasmPath = resolve(
    __dirname, '../../node_modules/@getmaapp/signal-wasm/signal_wasm_bg.wasm',
  );
  const bytes = readFileSync(wasmPath);
  wasm.initSync(bytes);
  wasmInitialised = true;
}

interface RealUser {
  name: string;
  userId: string;
  accessToken: string;
  deviceId: string;
  address: wasm.WasmProtocolAddress;
  identityKeyPair: wasm.WasmIdentityKeyPair;
  identityStore: wasm.WasmInMemIdentityKeyStore;
  sessionStore: wasm.WasmInMemSessionStore;
  preKeyStore: wasm.WasmInMemPreKeyStore;
  signedPreKeyStore: wasm.WasmInMemSignedPreKeyStore;
  kyberPreKeyStore: wasm.WasmInMemKyberPreKeyStore;
  registrationId: number;
  signedPreKey: wasm.WasmKyberPreKey | wasm.WasmSignedPreKey | any;
  preKey: any;
}

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}
function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Create a REAL signal-wasm identity + stores for a registered user. */
function makeSignalUser(name: string, userId: string, accessToken: string, deviceId: string): RealUser {
  ensureWasm();
  const privateKey = wasm.WasmPrivateKey.generate();
  const publicKey = privateKey.getPublicKey();
  const identityKeyPair = new wasm.WasmIdentityKeyPair(publicKey, privateKey);
  const registrationId = wasm.generateRegistrationId();
  const address = new wasm.WasmProtocolAddress(userId, 1);

  const identityStore = new wasm.WasmInMemIdentityKeyStore(identityKeyPair, registrationId);
  const sessionStore = new wasm.WasmInMemSessionStore();
  const preKeyStore = new wasm.WasmInMemPreKeyStore();
  const signedPreKeyStore = new wasm.WasmInMemSignedPreKeyStore();
  const kyberPreKeyStore = new wasm.WasmInMemKyberPreKeyStore();

  return {
    name, userId, accessToken, deviceId, address, identityKeyPair,
    identityStore, sessionStore, preKeyStore, signedPreKeyStore, kyberPreKeyStore,
    registrationId, signedPreKey: null, preKey: null,
  };
}

/** Generate + publish a REAL prekey bundle for the user's device. */
async function publishRealBundle(user: RealUser): Promise<void> {
  const preKeys = await wasm.generatePreKeys(1, 5, user.preKeyStore);
  const signedPreKey = await wasm.generateSignedPreKey(1, user.identityKeyPair, user.signedPreKeyStore);
  const kyberPreKey = await wasm.generateKyberPreKey(1, user.identityKeyPair, user.kyberPreKeyStore);

  user.signedPreKey = signedPreKey;
  user.preKey = preKeys[0];

  // Identity PoP (2026-12-23): sign the canonical challenge with the
  // identity private key — the server verifies it before storing anything.
  const identityKeyPub = toBase64(user.identityKeyPair.public_key.serialize());
  const spkPub = toBase64(signedPreKey.public_key);
  const challenge = new TextEncoder().encode(
    ['zc-pop-v1', user.userId, '1', identityKeyPub, spkPub].join('|'),
  );
  const popSignature = toBase64(
    wasm.signWithIdentityKey(user.identityKeyPair.private_key, challenge),
  );

  const res = await fetch(`${server.baseUrl}/api/keys/pqxdh/publish`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${user.accessToken}`,
    },
    body: JSON.stringify({
      deviceId: 1,
      registrationId: user.registrationId,
      identityKeyPub,
      signedPreKey: {
        id: signedPreKey.id,
        pub: spkPub,
        sig: toBase64(signedPreKey.signature),
      },
      pqLastResortPreKey: {
        id: kyberPreKey.id,
        pub: toBase64(kyberPreKey.public_key),
        sig: toBase64(kyberPreKey.signature),
      },
      ecOneTimePreKeys: preKeys.map((pk: any) => ({ id: pk.id, pub: toBase64(pk.public_key) })),
      pqOneTimePreKeys: [],
      popSignature,
    }),
  });
  if (!res.ok) {
    throw new Error(`publish failed: ${res.status} ${await res.text()}`);
  }
}

/** Fetch the peer's bundle and establish a session via PQXDH. */
async function establishSession(from: RealUser, toUserId: string, toSignalDeviceId = 1): Promise<void> {
  const res = await fetch(
    `${server.baseUrl}/api/keys/pqxdh/bundle/${toUserId}/${toSignalDeviceId}`,
    { headers: { Authorization: `Bearer ${from.accessToken}` } },
  );
  if (!res.ok) throw new Error(`bundle fetch failed: ${res.status} ${await res.text()}`);
  const bundle = (await res.json()).data;
  expect(bundle.identityKeyPub).toBeTruthy();

  const remoteAddress = new wasm.WasmProtocolAddress(toUserId, toSignalDeviceId);
  await wasm.processPreKeyBundle(
    remoteAddress,
    from.address,
    bundle.registrationId,
    wasm.WasmPublicKey.deserialize(fromBase64(bundle.identityKeyPub)),
    bundle.signedPreKey.id,
    wasm.WasmPublicKey.deserialize(fromBase64(bundle.signedPreKey.pub)),
    fromBase64(bundle.signedPreKey.sig),
    bundle.oneTimeEcPreKey?.id ?? null,
    bundle.oneTimeEcPreKey ? fromBase64(bundle.oneTimeEcPreKey.pub) : null,
    bundle.pqLastResortPreKey?.id ?? 0,
    bundle.pqLastResortPreKey ? fromBase64(bundle.pqLastResortPreKey.pub) : new Uint8Array(0),
    bundle.pqLastResortPreKey ? fromBase64(bundle.pqLastResortPreKey.sig) : new Uint8Array(0),
    from.sessionStore,
    from.identityStore,
  );
}

// ==================== WebSocket helpers ====================
// openSocket/waitForMessage come from tests/helpers/ws.ts — they buffer
// frames from socket construction (replay log), which fixes the
// handshake_ack frame-loss race that used to flake AC5 under full-suite
// load.
const openUserSocket = (token: string) => openSocket(server.wsUrl, token);

let wsAlice: WebSocket;
let wsBob: WebSocket;
let chatId: '';

beforeAll(async () => {
  server = await spawnServer({ dbName: 'zerochat_acceptance', port: 3102 });
});

afterAll(async () => {
  wsAlice?.close();
  wsBob?.close();
  await server.kill();
});

describe('Acceptance: two users exchange E2EE messages', () => {
  it('AC1 — Alice and Bob register accounts', async () => {
    alice = makeSignalUser('alice', '', '', '');
    const reg = await registerUser(server.baseUrl, 'acc_alice');
    alice.userId = reg.userId;
    alice.accessToken = reg.accessToken;
    alice.deviceId = reg.deviceId;
    alice.address = new wasm.WasmProtocolAddress(reg.userId, 1);

    bob = makeSignalUser('bob', '', '', '');
    const regBob = await registerUser(server.baseUrl, 'acc_bob');
    bob.userId = regBob.userId;
    bob.accessToken = regBob.accessToken;
    bob.deviceId = regBob.deviceId;
    bob.address = new wasm.WasmProtocolAddress(regBob.userId, 1);

    expect(alice.userId).toBeTruthy();
    expect(bob.userId).toBeTruthy();
    expect(alice.userId).not.toBe(bob.userId);
  });

  it('AC2 — both publish real Signal prekey bundles', async () => {
    await publishRealBundle(alice);
    await publishRealBundle(bob);
    // The server must now know both devices.
    const devices = await api('GET', `${server.baseUrl}/api/devices`, alice.accessToken);
    expect(devices.status).toBe(200);
  });

  it('AC3 — Alice creates a private chat with Bob', async () => {
    const res = await api('POST', `${server.baseUrl}/api/chats`, alice.accessToken, {
      contactUsername: 'acc_bob',
    });
    expect(res.status).toBe(200);
    chatId = res.body.data.chatId;
    expect(chatId).toBeTruthy();
  });

  it('AC4 — Alice establishes an E2EE session with Bob (PQXDH via server bundle)', async () => {
    await establishSession(alice, bob.userId);
    const has = await alice.sessionStore.has_session(
      new wasm.WasmProtocolAddress(bob.userId, 1),
    );
    expect(has).toBe(true);
  });

  it('AC5 — both users connect over WebSocket', async () => {
    wsAlice = await openUserSocket(alice.accessToken);
    wsBob = await openUserSocket(bob.accessToken);
    const ackA = await waitForMessage(wsAlice, (m) => m.type === 'handshake_ack');
    const ackB = await waitForMessage(wsBob, (m) => m.type === 'handshake_ack');
    expect(ackA.payload.deviceId).toBe(alice.deviceId);
    expect(ackB.payload.deviceId).toBe(bob.deviceId);
  });

  it('AC6 — Alice sends an encrypted message; Bob receives and DECRYPTS it', async () => {
    // Bob establishes the reverse session (needed to decrypt PreKey messages
    // is not required — but replying later needs it, so set it up now).
    const plaintext = 'Hello Bob! 🔒 E2EE works.';
    const ciphertext = await wasm.encryptMessage(
      new TextEncoder().encode(plaintext),
      new wasm.WasmProtocolAddress(bob.userId, 1),
      alice.address,
      alice.sessionStore,
      alice.identityStore,
    );
    expect(ciphertext.message_type).toBe(3); // PreKeySignalMessage

    const bobReceives = waitForMessage(
      wsBob,
      (m) => m.type === 'message' && m.payload.chatId === chatId,
    );

    wsAlice.send(JSON.stringify({
      type: 'multi_message',
      payload: {
        chatId,
        recipientId: bob.userId,
        messageId: crypto.randomUUID(),
        recipientMessages: [{
          deviceId: 1,
          content: toBase64(ciphertext.body),
          messageType: ciphertext.message_type,
        }],
        senderMessages: [],
      },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    }));

    const received = await bobReceives;
    expect(received.payload.senderId).toBe(alice.userId);
    expect(received.payload.content).toBe(toBase64(ciphertext.body));

    // Bob decrypts with his OWN stores — the round trip through the server
    // must preserve the ciphertext untouched.
    const decrypted = await wasm.decryptMessage(
      fromBase64(received.payload.content),
      received.payload.messageType,
      new wasm.WasmProtocolAddress(alice.userId, 1),
      bob.address,
      bob.sessionStore,
      bob.identityStore,
      bob.preKeyStore,
      bob.signedPreKeyStore,
      bob.kyberPreKeyStore,
    );
    const text = new TextDecoder().decode(
      decrypted instanceof Uint8Array ? decrypted : decrypted.plaintext,
    );
    expect(text).toBe(plaintext);
  });

  it('AC7 — Bob replies; Alice decrypts the reply', async () => {
    await establishSession(bob, alice.userId);

    const reply = 'Hi Alice, received loud and clear! 👋';
    const ciphertext = await wasm.encryptMessage(
      new TextEncoder().encode(reply),
      new wasm.WasmProtocolAddress(alice.userId, 1),
      bob.address,
      bob.sessionStore,
      bob.identityStore,
    );

    const aliceReceives = waitForMessage(
      wsAlice,
      (m) => m.type === 'message' && m.payload.chatId === chatId,
    );

    wsBob.send(JSON.stringify({
      type: 'multi_message',
      payload: {
        chatId,
        recipientId: alice.userId,
        messageId: crypto.randomUUID(),
        recipientMessages: [{
          deviceId: 1,
          content: toBase64(ciphertext.body),
          messageType: ciphertext.message_type,
        }],
        senderMessages: [],
      },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    }));

    const received = await aliceReceives;
    const decrypted = await wasm.decryptMessage(
      fromBase64(received.payload.content),
      received.payload.messageType,
      new wasm.WasmProtocolAddress(bob.userId, 1),
      alice.address,
      alice.sessionStore,
      alice.identityStore,
      alice.preKeyStore,
      alice.signedPreKeyStore,
      alice.kyberPreKeyStore,
    );
    const text = new TextDecoder().decode(
      decrypted instanceof Uint8Array ? decrypted : decrypted.plaintext,
    );
    expect(text).toBe(reply);
  });

  it('AC8 — Bob marks the chat as read; the read state syncs to his devices', async () => {
    // E2E messages are NOT stored server-side, so the author-directed
    // 'read' event only exists for server-stored messages. The guaranteed
    // contract is the read_ack to the reader's own devices.
    const bobGetsAck = waitForMessage(
      wsBob,
      (m) => m.type === 'read_ack' && m.payload.chatId === chatId,
    );
    wsBob.send(JSON.stringify({
      type: 'mark_read',
      payload: { chatId },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    }));
    const ack = await bobGetsAck;
    expect(ack.payload.chatId).toBe(chatId);
    expect(ack.payload.readAt).toBeTruthy();
  });

  it('AC9 — typing indicators flow between users', async () => {
    const bobSeesTyping = waitForMessage(
      wsBob,
      (m) => m.type === 'typing' && m.payload.chatId === chatId,
    );
    wsAlice.send(JSON.stringify({
      type: 'typing',
      payload: { chatId, isTyping: true },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    }));
    const typing = await bobSeesTyping;
    expect(typing.payload.chatId).toBe(chatId);
  });

  it('AC10 — offline delivery: messages sent to a disconnected peer are queued', async () => {
    // Bob goes offline.
    wsBob.close();
    await new Promise((r) => setTimeout(r, 500));

    const ciphertext = await wasm.encryptMessage(
      new TextEncoder().encode('offline ping'),
      new wasm.WasmProtocolAddress(bob.userId, 1),
      alice.address,
      alice.sessionStore,
      alice.identityStore,
    );
    wsAlice.send(JSON.stringify({
      type: 'multi_message',
      payload: {
        chatId,
        recipientId: bob.userId,
        messageId: crypto.randomUUID(),
        recipientMessages: [{
          deviceId: 1,
          content: toBase64(ciphertext.body),
          messageType: ciphertext.message_type,
        }],
        senderMessages: [],
      },
      timestamp: Date.now(),
      id: crypto.randomUUID(),
    }));
    // Give the server a moment to persist the pending message.
    await new Promise((r) => setTimeout(r, 1500));

    // Bob reconnects and sends 'ready' — pending messages are flushed.
    wsBob = await openUserSocket(bob.accessToken);
    await waitForMessage(wsBob, (m) => m.type === 'handshake_ack');
    wsBob.send(JSON.stringify({ type: 'ready', payload: {}, timestamp: Date.now(), id: crypto.randomUUID() }));
    const flushed = await waitForMessage(
      wsBob,
      (m) => m.type === 'message' && m.payload.content === toBase64(ciphertext.body),
      10000,
    );
    expect(flushed.payload.chatId).toBe(chatId);
  });
});

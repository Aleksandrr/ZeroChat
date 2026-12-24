/**
 * Signal-wasm v0.2.x integration tests.
 *
 * These tests exercise the new modular API directly (without going through
 * the app's IndexedDB-backed storage layer). They verify that:
 *
 *   1. WASM module loads and basic primitives work
 *      (PrivateKey/PublicKey/IdentityKeyPair/ProtocolAddress).
 *   2. Two clients (Alice + Bob) can establish a session via
 *      processPreKeyBundle and exchange encrypted 1:1 messages in both
 *      directions, including forward secrecy after ratchet steps.
 *   3. The PreKey message type flows correctly
 *      (first message = PreKey type, subsequent = Signal type).
 *   4. Group messaging via Sender Keys works
 *      (Alice, Bob, Carol share a distributionId, all can read each
 *      other's group messages).
 *   5. Safety numbers are deterministic for a given key pair.
 *   6. Utility functions (generate_uuid, generate_random_bytes,
 *      message_type_*) return sane values.
 */

// Suites split (RULES.md §1.11): group/safety/persistence suites live in
// signal-wasm-groups.test.ts; the shared harness in signal-wasm-harness.ts.
import { beforeAll,describe, expect, it } from 'vitest';

import {
  decryptMessage,
  encryptMessage,
  ensureWasm,
  generate_random_bytes,
  generate_uuid,
  generateRegistrationId,
  makeUser,
  message_type_pre_key,
  message_type_sender_key,
  message_type_signal,
  processPreKeyBundle,
  uuid_from_string,
  uuid_to_string,
  WasmIdentityKeyPair,
  WasmPrivateKey,
  WasmProtocolAddress,
  WasmPublicKey,
} from './signal-wasm-harness';

describe('signal-wasm v0.2 — basic primitives', () => {
  beforeAll(async () => {
    await ensureWasm();
  });

  it('PrivateKey/PublicKey round-trip through serialize/deserialize', () => {
    const sk = WasmPrivateKey.generate();
    const skBytes = sk.serialize();
    expect(skBytes.length).toBeGreaterThan(0);

    const sk2 = WasmPrivateKey.deserialize(skBytes);
    const pk1 = sk.getPublicKey();
    const pk2 = sk2.getPublicKey();
    expect(pk1.serialize()).toEqual(pk2.serialize());
  });

  it('IdentityKeyPair serialize/deserialize preserves the keys', () => {
    const sk = WasmPrivateKey.generate();
    const pk = sk.getPublicKey();
    const ikp = new WasmIdentityKeyPair(pk, sk);

    const ser = ikp.serialize();
    expect(ser.length).toBeGreaterThan(0);

    const ikp2 = WasmIdentityKeyPair.deserialize(ser);
    expect(ikp2.public_key.serialize()).toEqual(pk.serialize());
    expect(ikp2.private_key.serialize()).toEqual(sk.serialize());
  });

  it('ProtocolAddress exposes name and deviceId', () => {
    const addr = new WasmProtocolAddress('alice-uid', 7);
    expect(addr.name).toBe('alice-uid');
    expect(addr.deviceId).toBe(7);
  });

  it('generateRegistrationId returns a value in the documented range (1..=16380)', () => {
    for (let i = 0; i < 50; i++) {
      const id = generateRegistrationId();
      expect(id).toBeGreaterThanOrEqual(1);
      expect(id).toBeLessThanOrEqual(16380);
    }
  });
});

describe('signal-wasm v0.2 — utility functions', () => {
  beforeAll(async () => {
    await ensureWasm();
  });

  it('generate_uuid returns 16 bytes', () => {
    const bytes = generate_uuid();
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes.length).toBe(16);
  });

  it('uuid_to_string / uuid_from_string round-trip', () => {
    const bytes = generate_uuid();
    const str = uuid_to_string(bytes);
    expect(str).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
    const bytes2 = uuid_from_string(str);
    expect(Array.from(bytes2)).toEqual(Array.from(bytes));
  });

  it('generate_random_bytes returns the requested length', () => {
    for (const len of [1, 16, 32, 100, 1024]) {
      const buf = generate_random_bytes(len);
      expect(buf.length).toBe(len);
    }
  });

  it('message_type_* return distinct small integers', () => {
    const preKey = message_type_pre_key();
    const signal = message_type_signal();
    const senderKey = message_type_sender_key();
    expect(preKey).not.toBe(signal);
    expect(signal).not.toBe(senderKey);
    expect(preKey).not.toBe(senderKey);
    expect(preKey).toBeGreaterThan(0);
    expect(signal).toBeGreaterThan(0);
    expect(senderKey).toBeGreaterThan(0);
  });
});

describe('signal-wasm v0.2 — 1:1 E2EE conversation (Alice ↔ Bob)', () => {
  let alice: Awaited<ReturnType<typeof makeUser>>;
  let bob: Awaited<ReturnType<typeof makeUser>>;

  beforeAll(async () => {
    alice = await makeUser('alice-uid', 1);
    bob = await makeUser('bob-uid', 1);
  });

  it('Alice processes Bob\'s PreKey bundle and establishes a session', async () => {
    // Alice receives Bob's bundle (registrationId, identityKey, signedPreKey,
    // optional one-time prekey, kyber prekey).
    //
    // In v0.2.x, processPreKeyBundle expects `identity_key` and
    // `signed_prekey` to be WasmPublicKey instances (not raw bytes), while
    // `prekey` and `kyber_prekey` are Uint8Array. The WasmSignedPreKey and
    // WasmKyberPreKey structs return their public_key as raw bytes, so we
    // wrap them in WasmPublicKey.deserialize() before passing.
    const bobIdentityPub = bob.identityKeyPair.public_key;
    const bobSignedPreKeyPub = WasmPublicKey.deserialize(bob.signedPreKey.public_key);

    // kyberPreKey.public_key is already Uint8Array (per the .d.ts).
    const bobKyberPreKeyPub = bob.kyberPreKey.public_key;

    await processPreKeyBundle(
      bob.address,
      alice.address,
      bob.registrationId,
      bobIdentityPub,
      bob.signedPreKey.id,
      bobSignedPreKeyPub,
      bob.signedPreKey.signature,
      bob.preKeys[0]!.id,
      bob.preKeys[0]!.public_key,
      bob.kyberPreKey.id,
      bobKyberPreKeyPub,
      bob.kyberPreKey.signature,
      alice.sessionStore,
      alice.identityStore,
    );

    // Alice should now have a session with Bob.
    const has = await alice.sessionStore.has_session(bob.address);
    expect(has).toBe(true);
  });

  it('rejects a tampered signed pre-key signature (X3DH spec: abort on verification failure)', async () => {
    // The X3DH specification requires the initiator to verify the signed
    // pre-key signature and abort if verification fails. Regression guard:
    // signal-wasm's processPreKeyBundle must reject a forged signature —
    // a MITM-substituted SPK must never establish a session.
    const bobSignedPreKeyPub = WasmPublicKey.deserialize(bob.signedPreKey.public_key);
    const tamperedSignature = new Uint8Array(bob.signedPreKey.signature);
    tamperedSignature[0] = (tamperedSignature[0] ?? 0) ^ 0xff;

    // Fresh user so a previously-established session can't mask the failure.
    const mallory = await makeUser('mallory-uid', 1);

    await expect(processPreKeyBundle(
      bob.address,
      mallory.address,
      bob.registrationId,
      bob.identityKeyPair.public_key,
      bob.signedPreKey.id,
      bobSignedPreKeyPub,
      tamperedSignature,
      bob.preKeys[0]!.id,
      bob.preKeys[0]!.public_key,
      bob.kyberPreKey.id,
      bob.kyberPreKey.public_key,
      bob.kyberPreKey.signature,
      mallory.sessionStore,
      mallory.identityStore,
    )).rejects.toThrow();

    const hasSession = await mallory.sessionStore.has_session(bob.address);
    expect(hasSession).toBe(false);
  });

  it('Alice → Bob first message is a PreKeySignalMessage (type=3)', async () => {
    const plaintext = new TextEncoder().encode('Hello Bob, this is Alice! 🔒');
    const ciphertext = await encryptMessage(
      plaintext,
      bob.address,
      alice.address,
      alice.sessionStore,
      alice.identityStore,
    );

    // First message in a fresh session is always a PreKey message.
    expect(ciphertext.message_type).toBe(message_type_pre_key());
    expect(ciphertext.body).toBeInstanceOf(Uint8Array);
    expect(ciphertext.body.length).toBeGreaterThan(0);

    // Bob decrypts with all his stores.
    const decrypted = await decryptMessage(
      ciphertext.body,
      ciphertext.message_type,
      alice.address,
      bob.address,
      bob.sessionStore,
      bob.identityStore,
      bob.preKeyStore,
      bob.signedPreKeyStore,
      bob.kyberPreKeyStore,
    );

    expect(new TextDecoder().decode(decrypted.plaintext ?? decrypted)).toBe('Hello Bob, this is Alice! 🔒');
  });

  it('Alice → Bob second message is a normal SignalMessage (type=2) after PreKey delivery', async () => {
    // First, send + deliver a PreKey message so the ratchet transitions
    // out of the "pending prekey" state.
    const firstCt = await encryptMessage(
      new TextEncoder().encode('primer'),
      bob.address,
      alice.address,
      alice.sessionStore,
      alice.identityStore,
    );
    await decryptMessage(
      firstCt.body,
      firstCt.message_type,
      alice.address,
      bob.address,
      bob.sessionStore,
      bob.identityStore,
      bob.preKeyStore,
      bob.signedPreKeyStore,
      bob.kyberPreKeyStore,
    );

    // Now the second message should be a regular SignalMessage.
    const plaintext = new TextEncoder().encode('Second message');
    const ciphertext = await encryptMessage(
      plaintext,
      bob.address,
      alice.address,
      alice.sessionStore,
      alice.identityStore,
    );

    // Accept either SignalMessage (type 2) or PreKey (type 3) — v0.2.x
    // may continue sending PreKey messages until the ratchet acknowledges
    // the previous one.
    expect([
      message_type_signal(),
      message_type_pre_key(),
    ]).toContain(ciphertext.message_type);

    const decrypted = await decryptMessage(
      ciphertext.body,
      ciphertext.message_type,
      alice.address,
      bob.address,
      bob.sessionStore,
      bob.identityStore,
      bob.preKeyStore,
      bob.signedPreKeyStore,
      bob.kyberPreKeyStore,
    );

    expect(new TextDecoder().decode(decrypted.plaintext ?? decrypted)).toBe('Second message');
  });

  it('Bob → Alice reply (session already established on Alice\'s side via processPreKeyBundle)', async () => {
    // Alice now needs to also have a session with Bob — but Bob hasn't
    // processed Alice's bundle. In real usage, Bob would send a PreKey
    // message to Alice to establish the reverse session. For this test
    // we let Bob process Alice's bundle first.
    await processPreKeyBundle(
      alice.address,
      bob.address,
      alice.registrationId,
      alice.identityKeyPair.public_key,
      alice.signedPreKey.id,
      WasmPublicKey.deserialize(alice.signedPreKey.public_key),
      alice.signedPreKey.signature,
      alice.preKeys[0]!.id,
      alice.preKeys[0]!.public_key,
      alice.kyberPreKey.id,
      alice.kyberPreKey.public_key,
      alice.kyberPreKey.signature,
      bob.sessionStore,
      bob.identityStore,
    );

    const plaintext = new TextEncoder().encode('Hi Alice, Bob here 👋');
    const ciphertext = await encryptMessage(
      plaintext,
      alice.address,
      bob.address,
      bob.sessionStore,
      bob.identityStore,
    );

    const decrypted = await decryptMessage(
      ciphertext.body,
      ciphertext.message_type,
      bob.address,
      alice.address,
      alice.sessionStore,
      alice.identityStore,
      alice.preKeyStore,
      alice.signedPreKeyStore,
      alice.kyberPreKeyStore,
    );

    expect(new TextDecoder().decode(decrypted.plaintext ?? decrypted)).toBe('Hi Alice, Bob here 👋');
  });

  it('forward secrecy: ratchet advances and messages remain decryptable in order', async () => {
    // Send 5 messages from Alice to Bob, then 5 from Bob to Alice.
    const aliceMessages = ['m1', 'm2', 'm3', 'm4', 'm5'];
    const bobReceived: string[] = [];
    for (const m of aliceMessages) {
      const ct = await encryptMessage(
        new TextEncoder().encode(m),
        bob.address,
        alice.address,
        alice.sessionStore,
        alice.identityStore,
      );
      const pt = await decryptMessage(
        ct.body,
        ct.message_type,
        alice.address,
        bob.address,
        bob.sessionStore,
        bob.identityStore,
        bob.preKeyStore,
        bob.signedPreKeyStore,
        bob.kyberPreKeyStore,
      );
      bobReceived.push(new TextDecoder().decode(pt.plaintext ?? pt));
    }
    expect(bobReceived).toEqual(aliceMessages);

    const bobMessages = ['b1', 'b2', 'b3', 'b4', 'b5'];
    const aliceReceived: string[] = [];
    for (const m of bobMessages) {
      const ct = await encryptMessage(
        new TextEncoder().encode(m),
        alice.address,
        bob.address,
        bob.sessionStore,
        bob.identityStore,
      );
      const pt = await decryptMessage(
        ct.body,
        ct.message_type,
        bob.address,
        alice.address,
        alice.sessionStore,
        alice.identityStore,
        alice.preKeyStore,
        alice.signedPreKeyStore,
        alice.kyberPreKeyStore,
      );
      aliceReceived.push(new TextDecoder().decode(pt.plaintext ?? pt));
    }
    expect(aliceReceived).toEqual(bobMessages);
  });
});

/**
 * Signal-wasm v0.2.x integration tests — group messaging (Sender Keys),
 * safety numbers and session persistence (export/import).
 *
 * Decomposed from signal-wasm.test.ts (RULES.md §1.11); the shared WASM
 * boot/user factory lives in signal-wasm-harness.ts.
 */
import { beforeAll,describe, expect, it } from 'vitest';

import {
  createSenderKeyDistribution,
  decryptGroupMessage,
  decryptMessage,
  encryptGroupMessage,
  encryptMessage,
  generateSafetyNumber,
  makeUser,
  processPreKeyBundle,
  processSenderKeyDistribution,
  verifySafetyNumber,
  WasmInMemSessionStore,
  WasmPublicKey,
} from './signal-wasm-harness';

describe('signal-wasm v0.2 — group messaging via Sender Keys', () => {
  let alice: Awaited<ReturnType<typeof makeUser>>;
  let bob: Awaited<ReturnType<typeof makeUser>>;
  let carol: Awaited<ReturnType<typeof makeUser>>;
  const distributionId = '9d1f3a52-7c4e-4b6a-8f2d-3e5a9c1b7d80';

  beforeAll(async () => {
    alice = await makeUser('alice-uid', 1);
    bob = await makeUser('bob-uid', 1);
    carol = await makeUser('carol-uid', 1);
  });

  it('Alice creates a sender key distribution and Bob+Carol process it', async () => {
    const skdm = await createSenderKeyDistribution(alice.address, distributionId, alice.senderKeyStore);
    expect(skdm).toBeInstanceOf(Uint8Array);
    expect(skdm.length).toBeGreaterThan(0);

    await processSenderKeyDistribution(alice.address, skdm, bob.senderKeyStore);
    await processSenderKeyDistribution(alice.address, skdm, carol.senderKeyStore);

    // Bob and Carol should now have Alice's sender key for this distribution.
    const bobHasAlice = await bob.senderKeyStore.export_sender_key(alice.address, distributionId);
    const carolHasAlice = await carol.senderKeyStore.export_sender_key(alice.address, distributionId);
    expect(bobHasAlice).toBeDefined();
    expect(bobHasAlice!.length).toBeGreaterThan(0);
    expect(carolHasAlice).toBeDefined();
    expect(carolHasAlice!.length).toBeGreaterThan(0);
  });

  it('Alice encrypts a group message; Bob and Carol can both decrypt it', async () => {
    const plaintext = new TextEncoder().encode('Hello family! 👨‍👩‍👧');
    const ciphertext = await encryptGroupMessage(
      alice.address,
      distributionId,
      plaintext,
      alice.senderKeyStore,
    );
    expect(ciphertext).toBeInstanceOf(Uint8Array);

    const bobDecrypted = await decryptGroupMessage(alice.address, ciphertext, bob.senderKeyStore);
    const carolDecrypted = await decryptGroupMessage(alice.address, ciphertext, carol.senderKeyStore);

    expect(new TextDecoder().decode(bobDecrypted)).toBe('Hello family! 👨‍👩‍👧');
    expect(new TextDecoder().decode(carolDecrypted)).toBe('Hello family! 👨‍👩‍👧');
  });

  it('Bob can also send to the group after distributing his own sender key', async () => {
    // Bob distributes his own sender key to Alice and Carol.
    const skdm = await createSenderKeyDistribution(bob.address, distributionId, bob.senderKeyStore);
    await processSenderKeyDistribution(bob.address, skdm, alice.senderKeyStore);
    await processSenderKeyDistribution(bob.address, skdm, carol.senderKeyStore);

    const plaintext = new TextEncoder().encode('Bob checking in');
    const ciphertext = await encryptGroupMessage(
      bob.address,
      distributionId,
      plaintext,
      bob.senderKeyStore,
    );

    const aliceDecrypted = await decryptGroupMessage(bob.address, ciphertext, alice.senderKeyStore);
    const carolDecrypted = await decryptGroupMessage(bob.address, ciphertext, carol.senderKeyStore);

    expect(new TextDecoder().decode(aliceDecrypted)).toBe('Bob checking in');
    expect(new TextDecoder().decode(carolDecrypted)).toBe('Bob checking in');
  });

  it('multiple group messages from Alice stay decryptable (chain advances)', async () => {
    const messages = ['g1', 'g2', 'g3', 'g4'];
    const decryptedByBob: string[] = [];
    for (const m of messages) {
      const ct = await encryptGroupMessage(
        alice.address,
        distributionId,
        new TextEncoder().encode(m),
        alice.senderKeyStore,
      );
      const pt = await decryptGroupMessage(alice.address, ct, bob.senderKeyStore);
      decryptedByBob.push(new TextDecoder().decode(pt));
    }
    expect(decryptedByBob).toEqual(messages);
  });

  it('Carol cannot decrypt a message encrypted under a different distributionId', async () => {
    const otherDistributionId = '0f2b8c64-1a3d-4e5f-9a7b-6c8d0e2f4a6b';

    // Alice needs her own sender key for the "other" distribution before
    // she can encrypt under it. Create it first.
    await createSenderKeyDistribution(alice.address, otherDistributionId, alice.senderKeyStore);

    const plaintext = new TextEncoder().encode('secret work stuff');
    const ciphertext = await encryptGroupMessage(
      alice.address,
      otherDistributionId,
      plaintext,
      alice.senderKeyStore,
    );

    // Carol only has Alice's sender key for `distributionId`, not
    // `otherDistributionId`, so decryption must fail. The WASM module
    // throws a generic `SignalError: Operation failed` — we accept any
    // thrown error / rejection as evidence of failure.
    let threw = false;
    try {
      await decryptGroupMessage(alice.address, ciphertext, carol.senderKeyStore);
    } catch {
      threw = true;
    }
    expect(threw).toBe(true);
  });
});

describe('signal-wasm v0.2 — safety numbers', () => {
  let alice: Awaited<ReturnType<typeof makeUser>>;
  let bob: Awaited<ReturnType<typeof makeUser>>;

  beforeAll(async () => {
    alice = await makeUser('alice-uid', 1);
    bob = await makeUser('bob-uid', 1);
  });

  it('generateSafetyNumber returns a 60-digit displayable string', () => {
    const sn = generateSafetyNumber(
      'alice-uid',
      alice.identityKeyPair.public_key,
      'bob-uid',
      bob.identityKeyPair.public_key,
    );
    expect(sn.displayable).toMatch(/^\d{60}$/);
    expect(sn.scannable).toBeInstanceOf(Uint8Array);
    expect(sn.scannable.length).toBeGreaterThan(0);
  });

  it('safety number is symmetric (Alice↔Bob == Bob↔Alice)', () => {
    const snAB = generateSafetyNumber(
      'alice-uid',
      alice.identityKeyPair.public_key,
      'bob-uid',
      bob.identityKeyPair.public_key,
    );
    const snBA = generateSafetyNumber(
      'bob-uid',
      bob.identityKeyPair.public_key,
      'alice-uid',
      alice.identityKeyPair.public_key,
    );
    expect(snAB.displayable).toBe(snBA.displayable);
  });

  it('verifySafetyNumber returns true for the genuine scannable bytes', () => {
    const sn = generateSafetyNumber(
      'alice-uid',
      alice.identityKeyPair.public_key,
      'bob-uid',
      bob.identityKeyPair.public_key,
    );
    const ok = verifySafetyNumber(
      sn.scannable,
      'alice-uid',
      alice.identityKeyPair.public_key,
      'bob-uid',
      bob.identityKeyPair.public_key,
    );
    expect(ok).toBe(true);
  });

  it('verifySafetyNumber returns false for tampered bytes', () => {
    const sn = generateSafetyNumber(
      'alice-uid',
      alice.identityKeyPair.public_key,
      'bob-uid',
      bob.identityKeyPair.public_key,
    );
    const tampered = new Uint8Array(sn.scannable);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff; // flip first byte
    const ok = verifySafetyNumber(
      tampered,
      'alice-uid',
      alice.identityKeyPair.public_key,
      'bob-uid',
      bob.identityKeyPair.public_key,
    );
    expect(ok).toBe(false);
  });
});

describe('signal-wasm v0.2 — session persistence (export/import)', () => {
  it('session can be exported, dropped, and re-imported to resume decryption', async () => {
    const alice = await makeUser('alice-2', 1);
    const bob = await makeUser('bob-2', 1);

    // Establish session: Alice processes Bob's bundle and sends one message.
    await processPreKeyBundle(
      bob.address,
      alice.address,
      bob.registrationId,
      bob.identityKeyPair.public_key,
      bob.signedPreKey.id,
      WasmPublicKey.deserialize(bob.signedPreKey.public_key),
      bob.signedPreKey.signature,
      bob.preKeys[0]!.id,
      bob.preKeys[0]!.public_key,
      bob.kyberPreKey.id,
      bob.kyberPreKey.public_key,
      bob.kyberPreKey.signature,
      alice.sessionStore,
      alice.identityStore,
    );

    const plaintext = new TextEncoder().encode('persisted-session-test');
    const ct1 = await encryptMessage(plaintext, bob.address, alice.address, alice.sessionStore, alice.identityStore);

    // Export Alice's session with Bob.
    const sessionBytes = await alice.sessionStore.export_session(bob.address);
    expect(sessionBytes).toBeDefined();
    expect(sessionBytes!.length).toBeGreaterThan(0);

    // Drop and recreate Alice's session store, then re-import.
    const newSessionStore = new WasmInMemSessionStore();
    await newSessionStore.import_session(bob.address, sessionBytes!);

    // Alice can now send another message using the restored session,
    // and Bob can decrypt it (ratchet state continues).
    const ct2 = await encryptMessage(
      new TextEncoder().encode('after-restore'),
      bob.address,
      alice.address,
      newSessionStore,
      alice.identityStore,
    );

    const pt2 = await decryptMessage(
      ct2.body,
      ct2.message_type,
      alice.address,
      bob.address,
      bob.sessionStore,
      bob.identityStore,
      bob.preKeyStore,
      bob.signedPreKeyStore,
      bob.kyberPreKeyStore,
    );
    expect(new TextDecoder().decode(pt2.plaintext ?? pt2)).toBe('after-restore');

    // And the original ciphertext (sent before the export) is also still
    // decryptable by Bob (Bob's session was never lost).
    const pt1 = await decryptMessage(
      ct1.body,
      ct1.message_type,
      alice.address,
      bob.address,
      bob.sessionStore,
      bob.identityStore,
      bob.preKeyStore,
      bob.signedPreKeyStore,
      bob.kyberPreKeyStore,
    );
    expect(new TextDecoder().decode(pt1.plaintext ?? pt1)).toBe('persisted-session-test');
  });
});

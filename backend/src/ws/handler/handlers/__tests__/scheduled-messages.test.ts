import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { WebSocketManager } from '../../../manager.js';

// DATABASE_URL must be set BEFORE the Prisma client module is imported
// (vitest does not load backend/.env into process.env). Same pattern as
// chat-mute.test.ts, pointed at the shared test database.
process.env['DATABASE_URL'] =
  'postgresql://postgres@127.0.0.1:5432/zerochat_test';

const { prisma } = await import('../../../../prisma/client.js');
const { executeCommand } = await import('../command-handlers.js');
const {
  deliverDueScheduledMessages,
  SCHEDULE_MIN_DELAY_MS,
} = await import('../../../../services/scheduled-messages.js');

/**
 * message.schedule / message.schedule_cancel + the delivery sweep
 * (feature: delayed messages, owner directive 2026-09-21).
 *
 * Contract:
 *   - schedule stores ONLY ciphertext envelopes in a transit queue
 *     (scheduled_messages), bounded [now+10s, now+30d];
 *   - re-scheduling the same messageId replaces the pending row;
 *   - cancel is author-only; a foreign cancel is a 403;
 *   - the sweep delivers due private envelopes: online recipient
 *     devices get the `message` frame (wasScheduled), unread bumps,
 *     offline devices get pending rows, the transit row is deleted;
 *   - the scheduling device is skipped (it already has the local echo);
 *   - a non-participant cannot schedule.
 */

/** Minimal fake WS client: records sent frames per signal device id. */
class FakeClient {
  userId: string;
  deviceId: string;
  signalDeviceId: number;
  sent: Array<{ type: string; payload: Record<string, unknown> }>;

  constructor(userId: string, deviceId: string, signalDeviceId: number) {
    this.userId = userId;
    this.deviceId = deviceId;
    this.signalDeviceId = signalDeviceId;
    this.sent = [];
  }
  getUserId() { return this.userId; }
  getDeviceId() { return this.deviceId; }
  getSignalDeviceId() { return this.signalDeviceId; }
  send(frame: { type: string; payload: Record<string, unknown> }) {
    this.sent.push(frame);
    return true;
  }
}

function makeManagerWith(clients: FakeClient[]): WebSocketManager {
  return {
    getClientsByUserId: (userId: string) => clients.filter((c) => c.userId === userId),
  } as unknown as WebSocketManager;
}

describe('message.schedule / message.schedule_cancel (command handlers + sweep)', () => {
  let aliceId: string;
  let bobId: string;
  let chatId: string;
  // DB device UUIDs — the sweep resolves pending storage through the
  // Device table (same as the live pipeline), so fixtures need real rows.
  let bobDeviceUuid: string;
  let aliceOtherDeviceUuid: string;
  const managerStub = {} as WebSocketManager;

  beforeAll(async () => {
    const ts = Date.now();
    const alice = await prisma.user.create({
      data: { username: `sched_alice_${ts}`, displayName: 'Alice', password: 'x' },
    });
    const bob = await prisma.user.create({
      data: { username: `sched_bob_${ts}`, displayName: 'Bob', password: 'x' },
    });
    aliceId = alice.id;
    bobId = bob.id;

    const bobDevice = await prisma.device.create({
      data: {
        deviceId: `dev-sched-bob-${ts}`,
        signalDeviceId: 2,
        userId: bobId,
        name: 'Bob phone',
        type: 'WEB',
      },
    });
    const aliceOther = await prisma.device.create({
      data: {
        deviceId: `dev-sched-alice3-${ts}`,
        signalDeviceId: 3,
        userId: aliceId,
        name: 'Alice tablet',
        type: 'WEB',
      },
    });
    bobDeviceUuid = bobDevice.deviceId;
    aliceOtherDeviceUuid = aliceOther.deviceId;

    const chat = await prisma.chat.create({
      data: {
        type: 'PRIVATE',
        createdById: aliceId,
        chatUsers: {
          create: [
            { userId: aliceId, role: 'OWNER' },
            { userId: bobId, role: 'MEMBER' },
          ],
        },
      },
    });
    chatId = chat.id;
  });

  afterAll(async () => {
    const users = await prisma.user.findMany({
      where: { username: { startsWith: 'sched_' } },
      select: { id: true },
    });
    const ids = users.map((u) => u.id);
    if (ids.length > 0) {
      await prisma.scheduledMessage.deleteMany({ where: { senderId: { in: ids } } });
      const chats = await prisma.chat.findMany({
        where: { chatUsers: { some: { userId: { in: ids } } } },
        select: { id: true },
      });
      const chatIds = chats.map((c) => c.id);
      if (chatIds.length > 0) {
        await prisma.message.deleteMany({ where: { chatId: { in: chatIds } } });
        await prisma.chatUser.deleteMany({ where: { chatId: { in: chatIds } } });
        await prisma.chat.deleteMany({ where: { id: { in: chatIds } } });
      }
      await prisma.user.deleteMany({ where: { id: { in: ids } } });
    }
  });

  const envelope = (messageId: string) => ({
    chatId,
    messageId,
    kind: 'private' as const,
    sendAt: Date.now() + 60_000,
    recipientId: bobId,
    recipientMessages: [
      { deviceId: 2, content: 'Q0lQSEVSVEVYVA==', messageType: 2 },
    ],
    senderMessages: [
      { deviceId: 3, content: 'U0VMRkNPUlk=', messageType: 2 },
    ],
    metadata: {},
  });

  it('rejects a sendAt that is too soon', async () => {
    const payload = envelope('sched-too-soon');
    payload.sendAt = Date.now() + 1000;
    await expect(
      executeCommand(
        'message.schedule', payload, aliceId, managerStub,
        { deviceId: 'dev-alice-1', signalDeviceId: 1 },
      ),
    ).rejects.toThrow('слишком близкое');
  });

  it('rejects a sendAt beyond 30 days', async () => {
    const payload = envelope('sched-too-far');
    payload.sendAt = Date.now() + 31 * 24 * 3600 * 1000;
    await expect(
      executeCommand(
        'message.schedule', payload, aliceId, managerStub,
        { deviceId: 'dev-alice-1', signalDeviceId: 1 },
      ),
    ).rejects.toThrow('30 дней');
  });

  it('rejects scheduling from a non-participant', async () => {
    const ts = Date.now();
    const outsider = await prisma.user.create({
      data: { username: `sched_outsider_${ts}`, password: 'x' },
    });
    try {
      await expect(
        executeCommand(
          'message.schedule', envelope('sched-outsider'), outsider.id, managerStub,
          { deviceId: 'dev-out-1', signalDeviceId: 1 },
        ),
      ).rejects.toThrow('не участник');
    } finally {
      await prisma.user.delete({ where: { id: outsider.id } });
    }
  });

  it('schedules a valid envelope and stores ciphertext only', async () => {
    const result = await executeCommand(
      'message.schedule', envelope('sched-1'), aliceId, managerStub,
      { deviceId: 'dev-alice-1', signalDeviceId: 1 },
    ) as { scheduleId: string; messageId: string; sendAt: string };

    expect(result.messageId).toBe('sched-1');
    expect(result.sendAt).toBeTruthy();

    const row = await prisma.scheduledMessage.findUniqueOrThrow({
      where: { messageId: 'sched-1' },
    });
    expect(row.chatId).toBe(chatId);
    expect(row.senderId).toBe(aliceId);
    expect(row.senderDeviceId).toBe('dev-alice-1');
    expect(row.senderSignalDeviceId).toBe(1);
    expect(row.kind).toBe('private');
    // The payload is the ciphertext envelope — no plaintext contract.
    const payload = row.payload as Record<string, unknown>;
    expect((payload['recipientMessages'] as Array<Record<string, unknown>>)[0]?.['content'])
      .toBe('Q0lQSEVSVEVYVA==');
  });

  it('re-scheduling the same messageId replaces the pending row (idempotent retry)', async () => {
    const first = envelope('sched-2');
    first.sendAt = Date.now() + 120_000;
    await executeCommand(
      'message.schedule', first, aliceId, managerStub,
      { deviceId: 'dev-alice-1', signalDeviceId: 1 },
    );

    const second = envelope('sched-2');
    second.sendAt = Date.now() + 240_000;
    await executeCommand(
      'message.schedule', second, aliceId, managerStub,
      { deviceId: 'dev-alice-1', signalDeviceId: 1 },
    );

    const rows = await prisma.scheduledMessage.findMany({
      where: { messageId: 'sched-2' },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.sendAt.getTime()).toBe(second.sendAt);
  });

  it('cancel is author-only', async () => {
    await executeCommand(
      'message.schedule', envelope('sched-3'), aliceId, managerStub,
      { deviceId: 'dev-alice-1', signalDeviceId: 1 },
    );

    // Bob (the recipient, not the author) must not cancel.
    await expect(
      executeCommand('message.schedule_cancel', { chatId, messageId: 'sched-3' }, bobId, managerStub),
    ).rejects.toThrow('только автор');

    const result = await executeCommand(
      'message.schedule_cancel', { chatId, messageId: 'sched-3' }, aliceId, managerStub,
    );
    expect(result).toEqual({ cancelled: true });

    const row = await prisma.scheduledMessage.findUnique({ where: { messageId: 'sched-3' } });
    expect(row).toBeNull();

    // Second cancel is a no-op, not an error.
    const again = await executeCommand(
      'message.schedule_cancel', { chatId, messageId: 'sched-3' }, aliceId, managerStub,
    );
    expect(again).toEqual({ cancelled: false });
  });

  it('the sweep delivers a due private envelope and clears the queue', async () => {
    // Devices: bob@signalId=2 online, alice's other device@3 online.
    const bobClient = new FakeClient(bobId, bobDeviceUuid, 2);
    const aliceOther = new FakeClient(aliceId, aliceOtherDeviceUuid, 3);
    const manager = makeManagerWith([bobClient, aliceOther]);

    // A due row (sendAt in the past — bypasses the schedule command bounds
    // on purpose: the sweep must handle whatever is due).
    await prisma.scheduledMessage.create({
      data: {
        chatId,
        senderId: aliceId,
        senderDeviceId: 'dev-alice-1',
        senderSignalDeviceId: 1,
        messageId: 'sched-due',
        kind: 'private',
        sendAt: new Date(Date.now() - 1000),
        payload: envelope('sched-due'),
      },
    });

    const delivered = await deliverDueScheduledMessages(manager);
    expect(delivered).toBeGreaterThanOrEqual(1);

    // Bob's online device received the message frame.
    const bobFrame = bobClient.sent.find((f) => f.type === 'message');
    expect(bobFrame).toBeTruthy();
    expect(bobFrame!.payload['chatId']).toBe(chatId);
    expect(bobFrame!.payload['senderId']).toBe(aliceId);
    expect(bobFrame!.payload['messageId']).toBe('sched-due');
    expect(bobFrame!.payload['wasScheduled']).toBe(true);
    expect(bobFrame!.payload['unreadCount']).toBe(1);

    // Alice's OTHER device got the self-delivery echo...
    const selfFrame = aliceOther.sent.find((f) => f.type === 'message');
    expect(selfFrame).toBeTruthy();
    expect(selfFrame!.payload['isSelfDelivery']).toBe(true);

    // ...and the transit row is gone.
    const row = await prisma.scheduledMessage.findUnique({ where: { messageId: 'sched-due' } });
    expect(row).toBeNull();

    // Unread bumped exactly once for Bob.
    const bobChatUser = await prisma.chatUser.findUniqueOrThrow({
      where: { chatId_userId: { chatId, userId: bobId } },
    });
    expect(bobChatUser.unreadCount).toBe(1);
  });

  it('the sweep stores pending rows for OFFLINE recipient devices', async () => {
    // Nobody online.
    const manager = makeManagerWith([]);

    await prisma.scheduledMessage.create({
      data: {
        chatId,
        senderId: aliceId,
        senderDeviceId: 'dev-alice-1',
        senderSignalDeviceId: 1,
        messageId: 'sched-offline',
        kind: 'private',
        sendAt: new Date(Date.now() - 1000),
        payload: envelope('sched-offline'),
      },
    });

    await deliverDueScheduledMessages(manager);

    // Pending row for bob's device (signal id 2), id shape matches the
    // live multi-device pipeline: `${messageId}-${deviceId}`.
    const pending = await prisma.message.findUnique({
      where: { id: 'sched-offline-2' },
    });
    expect(pending).toBeTruthy();
    expect(pending!.encrypted).toBe(true);
    expect(pending!.authorId).toBe(aliceId);

    const row = await prisma.scheduledMessage.findUnique({ where: { messageId: 'sched-offline' } });
    expect(row).toBeNull();
  });

  it('SCHEDULE_MIN_DELAY_MS keeps the floor at 10 seconds (tests + "через минуту")', () => {
    expect(SCHEDULE_MIN_DELAY_MS).toBe(10_000);
  });
});

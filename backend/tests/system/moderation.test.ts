/**
 * MODERATION — system tests for iteration #56 (MODERATOR rights).
 *
 * Live-server E2E through the real WS command bus:
 *   1. MODERATOR deletes a MEMBER's pending (offline-queue) message for
 *      everyone → ack 'executed', the row is gone, and receivers get a
 *      command_event enriched with issuer.chatRole='MODERATOR' (the
 *      E2EE receivers' authority signal).
 *   2. MEMBER tries the same → PERMISSION_DENIED (flat model: moderation
 *      roles only).
 *   3. MODERATOR kicks a MEMBER via participant.remove → ack, chatUser
 *      row deleted.
 *   4. MODERATOR cannot kick the OWNER (owner protection).
 *
 * Pending rows are inserted via direct SQL (messages with
 * metadata.pendingDeviceId) — the same rows the server's DELETE targets.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RawData } from 'ws';
import WebSocket from 'ws';
import { Client } from 'pg';
import {
  api,
  publishDummyKeys,
  registerUser,
  spawnServer,
  type SpawnedServer,
} from '../helpers/server';

let server: SpawnedServer;
let owner: Awaited<ReturnType<typeof registerUser>>;
let moderator: Awaited<ReturnType<typeof registerUser>>;
let member: Awaited<ReturnType<typeof registerUser>>;
let kickTarget: Awaited<ReturnType<typeof registerUser>>;
let chatId = '';
let pg: Client;

// ==================== WebSocket helpers (privacy.test.ts pattern) =======

function waitForMessage(
  ws: WebSocket,
  predicate: (msg: any) => boolean,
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
        if (predicate(msg)) done(() => resolve(msg));
      } catch {
        /* ignore non-JSON */
      }
    };
    const onClose = () => done(() => reject(new Error('WS closed')));
    const onError = (err: Error) => done(() => reject(err));
    ws.on('message', onMessage);
    ws.on('close', onClose);
    ws.on('error', onError);
  });
}

function openSocket(token: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${server.wsUrl}?token=${encodeURIComponent(token)}`);
    const timer = setTimeout(() => reject(new Error('WS connect timeout')), 10000);
    ws.on('open', () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.on('error', (err: Error) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

const isHandshakeAck = (msg: any) => msg?.type === 'handshake_ack';

/** Отправляет команду через command bus и ждёт ack/error для commandId. */
function sendCommand(
  ws: WebSocket,
  sender: Awaited<ReturnType<typeof registerUser>>,
  command: string,
  payload: Record<string, unknown>,
): Promise<any> {
  const commandId = crypto.randomUUID();
  const frame = {
    type: 'command',
    payload: {
      commandId,
      command,
      payload,
      metadata: {
        version: 1,
        issuer: { userId: sender.userId, deviceId: sender.deviceId, signalDeviceId: 1 },
        priority: 'normal',
        encrypted: false,
        createdAt: Date.now(),
      },
    },
    timestamp: Date.now(),
    id: commandId,
  };
  ws.send(JSON.stringify(frame));
  return waitForMessage(
    ws,
    (msg: any) =>
      (msg?.type === 'command_ack' || msg?.type === 'command_error')
      && msg?.payload?.commandId === commandId,
    15000,
    `${command} ack`,
  );
}

/** Вставляет pending-сообщение (offline-очередь) от автора. */
async function insertPendingMessage(authorId: string): Promise<string> {
  const id = crypto.randomUUID();
  await pg.query(
    `INSERT INTO messages ("id", "chatId", "authorId", "content", "type", "metadata", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, 'TEXT', $5::jsonb, now(), now())`,
    [id, chatId, authorId, 'mod-e2e-' + id.slice(0, 8), JSON.stringify({ pendingDeviceId: 'dev-e2e' })],
  );
  return id;
}

async function messageRowExists(id: string): Promise<boolean> {
  const r = await pg.query('SELECT 1 FROM messages WHERE id = $1', [id]);
  return r.rowCount === 1;
}

// ==================== Suite ====================

describe('Moderation (iteration #56) — system', () => {
  let wsMod: WebSocket;
  let wsMember: WebSocket;

  beforeAll(async () => {
    server = await spawnServer({ dbName: 'zerochat_moderation', port: 3105 });
    const stamp = Date.now();

    owner = await registerUser(server.baseUrl, `mod_owner_${stamp}`);
    moderator = await registerUser(server.baseUrl, `mod_mod_${stamp}`);
    member = await registerUser(server.baseUrl, `mod_member_${stamp}`);
    kickTarget = await registerUser(server.baseUrl, `mod_kick_${stamp}`);
    for (const u of [owner, moderator, member, kickTarget]) {
      await publishDummyKeys(server.baseUrl, u.accessToken);
    }

    // Группа от owner с тремя участниками (participants = usernames).
    const created = await api('POST', `${server.baseUrl}/api/chats/group`, owner.accessToken, {
      name: 'mod-e2e',
      participants: [`mod_mod_${stamp}`, `mod_member_${stamp}`, `mod_kick_${stamp}`],
      requireApproval: false,
      historyAccess: 'ALL',
    });
    expect(created.status).toBe(200);
    chatId = created.body?.data?.chatId;
    expect(chatId).toBeTruthy();

    pg = new Client({ connectionString: `postgresql://postgres@127.0.0.1:5432/zerochat_moderation` });
    await pg.connect();

    // Назначаем модератора через ЖИВОЙ путь — WS-команду participant.role_update
    // от OWNER (REST-роут /participants/:userId/role удалён, директива
    // «вычищаем лишнее api», #63: у него не было ни одного вызова из UI).
    const wsOwner = await openSocket(owner.accessToken);
    await waitForMessage(wsOwner, isHandshakeAck, 15000, 'owner handshake');
    const roleAck = await sendCommand(wsOwner, owner, 'participant.role_update', {
      chatId,
      userId: moderator.userId,
      newRole: 'MODERATOR',
    });
    expect(roleAck?.payload?.status).toBe('executed');
    wsOwner.close();

    wsMod = await openSocket(moderator.accessToken);
    await waitForMessage(wsMod, isHandshakeAck, 15000, 'moderator handshake');
    wsMember = await openSocket(member.accessToken);
    await waitForMessage(wsMember, isHandshakeAck, 15000, 'member handshake');
  }, 90000);

  afterAll(async () => {
    try { wsMod?.close(); } catch { /* ignore */ }
    try { wsMember?.close(); } catch { /* ignore */ }
    try { await pg?.end(); } catch { /* ignore */ }
    await server?.kill();
  });

  it('MODERATOR удаляет чужое pending-сообщение: ack + enriched command_event + строка удалена', async () => {
    const msgId = await insertPendingMessage(member.userId);
    expect(await messageRowExists(msgId)).toBe(true);

    const ackP = sendCommand(wsMod, moderator, 'message.delete', {
      messageId: msgId,
      chatId,
      deleteForEveryone: true,
    });
    // Получатель (member) должен получить command_event с server-enriched
    // issuer.chatRole — ключевой сигнал для E2EE-получателей.
    const eventP = waitForMessage(
      wsMember,
      (msg: any) => msg?.type === 'command_event' && msg?.payload?.commandType === 'message.delete',
      15000,
      'moderation command_event',
    );
    const [ack, event] = await Promise.all([ackP, eventP]);

    expect(ack.type).toBe('command_ack');
    expect(ack.payload.status).toBe('executed');
    expect(event.payload.issuer.userId).toBe(moderator.userId);
    expect(event.payload.issuer.chatRole).toBe('MODERATOR');
    expect(await messageRowExists(msgId)).toBe(false);
  });

  it('MEMBER не может удалить чужое pending-сообщение: PERMISSION_DENIED', async () => {
    const msgId = await insertPendingMessage(moderator.userId);
    const ack = await sendCommand(wsMember, member, 'message.delete', {
      messageId: msgId,
      chatId,
      deleteForEveryone: true,
    });
    expect(ack.type).toBe('command_error');
    expect(ack.payload.error.code).toBe('PERMISSION_DENIED');
    // Строка не тронута.
    expect(await messageRowExists(msgId)).toBe(true);
    await pg.query('DELETE FROM messages WHERE id = $1', [msgId]);
  });

  it('MEMBER удаляет СВОЁ pending-сообщение для всех — по-прежнему можно', async () => {
    const msgId = await insertPendingMessage(member.userId);
    const ack = await sendCommand(wsMember, member, 'message.delete', {
      messageId: msgId,
      chatId,
      deleteForEveryone: true,
    });
    expect(ack.type).toBe('command_ack');
    expect(ack.payload.status).toBe('executed');
    expect(await messageRowExists(msgId)).toBe(false);
  });

  it('MODERATOR исключает MEMBER через participant.remove', async () => {
    // Находим userId жертвы через групповую инфу (REST).
    const info = await api('GET', `${server.baseUrl}/api/chats/${chatId}/group-info`, owner.accessToken);
    const victim = info.body?.data?.participants?.find(
      (p: { userId: string; username: string }) => p.username && p.username.startsWith('mod_kick'),
    );
    expect(victim).toBeTruthy();

    const ack = await sendCommand(wsMod, moderator, 'participant.remove', {
      chatId,
      userId: victim.userId,
    });
    expect(ack.type).toBe('command_ack');
    expect(ack.payload.status).toBe('executed');

    const rows = await pg.query(
      'SELECT 1 FROM chat_users WHERE "chatId" = $1 AND "userId" = $2',
      [chatId, victim.userId],
    );
    expect(rows.rowCount).toBe(0);
  });

  it('MODERATOR НЕ может исключить OWNER', async () => {
    const ack = await sendCommand(wsMod, moderator, 'participant.remove', {
      chatId,
      userId: owner.userId,
    });
    expect(ack.type).toBe('command_error');
    // Лестница отказывает уже в permission-слое (canRemoveParticipant):
    // OWNER неприкосновенен.
    expect(ack.payload.error.code).toBe('PERMISSION_DENIED');
    // Участие owner не тронуто.
    const rows = await pg.query(
      'SELECT 1 FROM chat_users WHERE "chatId" = $1 AND "userId" = $2',
      [chatId, owner.userId],
    );
    expect(rows.rowCount).toBe(1);
  });
});

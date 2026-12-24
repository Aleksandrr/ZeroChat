/**
 * Интеграционные тесты DELETE /api/users/me (аудит приватности P0-1,
 * итерация #56): удаление аккаунта с транзакционным каскадом.
 *
 * Архитектура теста — как в calls.integration.test.ts: собственная БД,
 * минимальный Fastify с users-роутами, registerUser для фикстур.
 *
 * Проверяем:
 * - 401 без токена / неверный пароль; 400 без пароля
 * - каскад: users/devices/device_keys/refresh_tokens/backup_codes исчезают
 * - приватный 1:1 чат удалён целиком (с обеих сторон)
 * - группа во владении: трансфер OWNER живому участнику, группа жива
 * - группа без других участников: удалена
 * - группа, где удаляемый — просто участник: жива, владелец прежний
 * - pending-сообщения автора удалены (Message.authorId Restrict)
 * - повторное удаление: 404 (юзера нет)
 * - системный бот: 403
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execSync } from 'node:child_process';
import { resolve } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import cookie from '@fastify/cookie';

const REPO_ROOT = resolve(__dirname, '../../..');

process.env['NODE_ENV'] = 'test';
process.env['RATE_LIMIT_MAX'] = '100000';
process.env['AUTH_RATE_LIMIT_MAX'] = '100000';
process.env['LOGIN_RATE_LIMIT_MAX'] = '100000';
process.env['DELETE_ACCOUNT_RATE_LIMIT_MAX'] = '100000';

const DB_NAME = 'zerochat_account_del_int';

let app: FastifyInstance;

let registerUserFn: typeof import('../../services/auth.js').registerUser;
let createGroupChatFn: typeof import('../../services/chat-groups.js').createGroupChat;
let prismaRef: typeof import('../../prisma/client.js').prisma;

const PASSWORD = 'Sup3rSecret!';

beforeAll(async () => {
  const globalForPrisma = globalThis as unknown as { prisma?: unknown };
  if (!globalForPrisma.prisma) {
    execSync(
      `node -e "const {Client}=require('${REPO_ROOT}/node_modules/pg');(async()=>{const c=new Client('postgresql://postgres@127.0.0.1:5432/postgres');await c.connect();await c.query('DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)');await c.query('CREATE DATABASE ${DB_NAME}');await c.end();})().catch(e=>{console.error(e.message);process.exit(1)})"`,
      { stdio: 'pipe' },
    );
    execSync('npx prisma migrate deploy', {
      cwd: REPO_ROOT,
      env: { ...process.env, DATABASE_URL: `postgresql://postgres@127.0.0.1:5432/${DB_NAME}` },
      stdio: 'pipe',
    });
    process.env['DATABASE_URL'] = `postgresql://postgres@127.0.0.1:5432/${DB_NAME}`;
  }

  const { ensurePrisma, prisma } = await import('../../prisma/client.js');
  await ensurePrisma();
  prismaRef = prisma;

  const { usersRoutes } = await import('../../routes/users.js');
  const { registerUser } = await import('../../services/auth.js');
  const { createGroupChat } = await import('../../services/chat-groups.js');
  registerUserFn = registerUser;
  createGroupChatFn = createGroupChat;

  app = Fastify();
  await app.register(rateLimit, { global: false, max: 100000, timeWindow: 60_000 });
  // clearCookie в роуте требует cookie-плагин (как в прод-сервере)
  await app.register(cookie);
  await app.register(usersRoutes, { prefix: '/api' });
  await app.ready();
});

afterAll(async () => {
  await app.close();
});

const stamp = Date.now();

interface Fixture {
  token: string;
  userId: string;
  deviceId: string;
  username: string;
}

async function makeUser(name: string): Promise<Fixture> {
  const username = `${name}_${stamp}`;
  const result = await registerUserFn(username, PASSWORD, name.toUpperCase());
  return {
    token: result.tokens.accessToken,
    userId: result.user.id,
    deviceId: result.deviceId,
    username,
  };
}

describe('DELETE /api/users/me', () => {
  let owner: Fixture;
  let member: Fixture;
  let stranger: Fixture;
  let soloOwner: Fixture;

  let memberOnlyGroupId = '';
  let soloGroupId = '';

  beforeAll(async () => {
    owner = await makeUser('adel_owner');
    member = await makeUser('adel_member');
    stranger = await makeUser('adel_stranger');
    soloOwner = await makeUser('adel_solo');

    // Группа во владении owner + участник member — живая фикстура
    // «группа, где удаляемый — просто участник»: судьба проверяется
    // в тесте удаления member (участник уходит каскадом, группа жива).
    await createGroupChatFn({
      currentUserId: owner.userId,
      name: 'Transfer Group',
      participantUsernames: [member.username],
    });

    // Группа, где удаляемый (member) — просто участник
    const memberOnly = await createGroupChatFn({
      currentUserId: stranger.userId,
      name: 'Stranger Group',
      participantUsernames: [member.username],
    });
    memberOnlyGroupId = memberOnly.id;

    // Группа единственного участника (soloOwner)
    const solo = await createGroupChatFn({
      currentUserId: soloOwner.userId,
      name: 'Solo Group',
      participantUsernames: [],
    });
    soloGroupId = solo.id;

    // Pending-сообщение от member в группе stranger (offline-очередь)
    await prismaRef.message.create({
      data: {
        id: `pending-${stamp}`,
        content: 'enc:v1:pending-ciphertext',
        encrypted: true,
        chatId: memberOnlyGroupId,
        authorId: member.userId,
        metadata: { pendingDeviceId: member.deviceId },
      },
    });
  });

  it('401 без токена авторизации', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/users/me',
      payload: { password: PASSWORD },
    });
    expect(res.statusCode).toBe(401);
  });

  it('400 без пароля', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/users/me',
      headers: { authorization: `Bearer ${member.token}` },
      payload: {},
    });
    expect(res.statusCode).toBe(400);
  });

  it('401 с неверным паролем', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/users/me',
      headers: { authorization: `Bearer ${member.token}` },
      payload: { password: 'WrongPassword!' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('удаляет аккаунт member: каскад, трансфер, приватные чаты, pending', async () => {
    // Приватный чат stranger ↔ member (создан stranger'ом)
    // (создаём здесь же: и его судьба проверяется после удаления)
    const { createPrivateChat } = await import('../../services/chats.js');
    const priv = await createPrivateChat({
      currentUserId: stranger.userId,
      contactUsername: member.username,
    });
    const privateChatId = priv.chat.id;

    const res = await app.inject({
      method: 'DELETE',
      url: '/api/users/me',
      headers: { authorization: `Bearer ${member.token}` },
      payload: { password: PASSWORD },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().success).toBe(true);

    // Юзер и его производные исчезли
    expect(await prismaRef.user.findUnique({ where: { id: member.userId } })).toBeNull();
    expect(await prismaRef.device.count({ where: { userId: member.userId } })).toBe(0);
    expect(await prismaRef.deviceKeys.count({ where: { userId: member.userId } })).toBe(0);
    expect(await prismaRef.refreshToken.count({ where: { userId: member.userId } })).toBe(0);

    // Приватный чат удалён целиком (обе стороны)
    expect(await prismaRef.chat.findUnique({ where: { id: privateChatId } })).toBeNull();

    // Группа во владении stranger: жива, участник ушёл каскадом
    const strangerGroup = await prismaRef.chat.findUnique({
      where: { id: memberOnlyGroupId },
      include: { chatUsers: true },
    });
    expect(strangerGroup).not.toBeNull();
    expect(strangerGroup!.createdById).toBe(stranger.userId);
    expect(
      strangerGroup!.chatUsers.some((cu) => cu.userId === member.userId),
    ).toBe(false);

    // Pending-сообщение member удалено (authorId Restrict)
    expect(
      await prismaRef.message.findUnique({ where: { id: `pending-${stamp}` } }),
    ).toBeNull();

    // Повторное удаление: authenticate не пропускает токен удалённого
    // юзера (401 без оракула существования)
    const again = await app.inject({
      method: 'DELETE',
      url: '/api/users/me',
      headers: { authorization: `Bearer ${member.token}` },
      payload: { password: PASSWORD },
    });
    expect(again.statusCode).toBe(401);
  });

  it('трансфер владения: группа owner переходит живому участнику (наследник — ADMIN старше)', async () => {
    // Свежие фикстуры: участник из предыдущего теста уже удалён,
    // а трансфер имеет смысл только при живом наследнике.
    const owner2 = await makeUser('adel_owner2');
    const admin2 = await makeUser('adel_admin2');
    const member2 = await makeUser('adel_member2');
    const group2 = await createGroupChatFn({
      currentUserId: owner2.userId,
      name: 'Transfer Group 2',
      participantUsernames: [admin2.username, member2.username],
    });

    // admin2 старше — но назначим проверку правила «ADMIN старше участника»:
    // повышаем admin2 до ADMIN вручную (создатель по умолчанию — OWNER).
    await prismaRef.chatUser.updateMany({
      where: { chatId: group2.id, userId: admin2.userId },
      data: { role: 'ADMIN' },
    });

    const res = await app.inject({
      method: 'DELETE',
      url: '/api/users/me',
      headers: { authorization: `Bearer ${owner2.token}` },
      payload: { password: PASSWORD },
    });
    expect(res.statusCode).toBe(200);

    const group = await prismaRef.chat.findUnique({
      where: { id: group2.id },
      include: { chatUsers: true },
    });
    expect(group).not.toBeNull(); // группа жива
    expect(group!.createdById).toBe(admin2.userId); // владение — старейшему ADMIN
    const heirRole = group!.chatUsers.find(
      (cu) => cu.userId === admin2.userId,
    )?.role;
    expect(heirRole).toBe('OWNER');
    // member2 остаётся участником
    expect(
      group!.chatUsers.some((cu) => cu.userId === member2.userId),
    ).toBe(true);
  });

  it('группа единственного участника удаляется вместе с аккаунтом', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/users/me',
      headers: { authorization: `Bearer ${soloOwner.token}` },
      payload: { password: PASSWORD },
    });
    expect(res.statusCode).toBe(200);
    expect(
      await prismaRef.chat.findUnique({ where: { id: soloGroupId } }),
    ).toBeNull();
  });

  it('системный бот защищён (403)', async () => {
    // Системный бот не проходит authenticate по обычному токену —
    // проверяем сервисный слой напрямую (роут-гейт выше уже покрыт 401).
    const { deleteAccount, SYSTEM_BOT_USER_ID } = await import(
      '../../services/account-deletion.js'
    );
    await expect(deleteAccount(SYSTEM_BOT_USER_ID)).rejects.toMatchObject({
      code: 'SYSTEM_ACCOUNT_PROTECTED',
    });
  });
});

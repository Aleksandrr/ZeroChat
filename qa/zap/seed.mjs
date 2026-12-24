#!/usr/bin/env node
// =============================================================================
// seed.mjs — сидит данные для ZAP-скана (iter66): 2 пользователя, личный чат,
// группа с инвайт-кодом. Токены сохраняются в qa/zap/out/seed.json и
// используются gen-plan.mjs (Authorization) для аутентифицированных проб.
//
// Требует запущенных целей: bash qa/zap/start-targets.sh
// Запуск: node qa/zap/seed.mjs
// =============================================================================
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'qa', 'zap', 'out');
mkdirSync(OUT, { recursive: true });

const BE = process.env.BE_URL || 'http://127.0.0.1:3101';
const SUFFIX = Math.random().toString(36).slice(2, 8);

async function api(path, { method = 'GET', token, body } = {}) {
  const res = await fetch(`${BE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* не-JSON ответ */ }
  return { status: res.status, json, text };
}

async function register(name) {
  const username = `zap_seed_${name}_${SUFFIX}`;
  const r = await api('/api/auth/register', {
    method: 'POST',
    body: {
      username,
      password: 'Zap#Seed123',
      displayName: `Zap Seed ${name === 'a' ? 'Alice' : 'Bob'}`,
    },
  });
  if (r.status !== 201 && r.status !== 200) {
    throw new Error(`register ${username}: HTTP ${r.status} ${r.text.slice(0, 300)}`);
  }
  return {
    username,
    userId: r.json.user.id,
    token: r.json.data.accessToken,
    deviceId: r.json.data.deviceId,
  };
}

const alice = await register('a');
const bob = await register('b');

// Личный чат Alice -> Bob (POST /api/chats ожидает contactUsername)
const dm = await api('/api/chats', {
  method: 'POST',
  token: alice.token,
  body: { contactUsername: bob.username },
});
let privateChatId = dm.json?.data?.chat?.id ?? dm.json?.data?.chatId ?? null;
if (!privateChatId && dm.status >= 400) {
  // возможен дедуп существующего direct-чата — достаём из списка
  const list = await api('/api/chats', { token: alice.token });
  privateChatId =
    list.json?.data?.find((c) => c.type === 'DIRECT')?.id ??
    list.json?.data?.chats?.find((c) => c.type === 'DIRECT')?.id ??
    null;
}

// Группа с инвайт-кодом
const grp = await api('/api/chats/group', {
  method: 'POST',
  token: alice.token,
  body: { name: `Zap Scan Group ${SUFFIX}`, participants: [bob.username] },
});
const groupId = grp.json?.data?.chat?.id ?? grp.json?.data?.chatId ?? grp.json?.data?.group?.id ?? null;

let inviteCode = null;
if (groupId) {
  const inv = await api(`/api/chats/${groupId}/invite-link`, {
    method: 'POST',
    token: alice.token,
    body: {},
  });
  inviteCode = inv.json?.data?.code ?? inv.json?.data?.invite?.code ?? inv.json?.data?.inviteCode ?? null;
}

const seed = {
  createdAt: new Date().toISOString(),
  users: [alice, bob],
  privateChatId,
  groupId,
  inviteCode,
};
writeFileSync(join(OUT, 'seed.json'), `${JSON.stringify(seed, null, 2)}\n`);
console.log(
  `seed OK: alice=${alice.username} bob=${bob.username} dm=${privateChatId} group=${groupId} invite=${inviteCode}`,
);

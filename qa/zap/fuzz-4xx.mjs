#!/usr/bin/env node
// fuzz-4xx.mjs — ручная верификация контракта 4xx на невалидных параметрах
// (iter66: воспроизведение находки «500 на невалидируемых path-параметрах»).
// Запуск: node qa/zap/fuzz-4xx.mjs
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const seed = JSON.parse(readFileSync(join(ROOT, 'qa', 'zap', 'out', 'seed.json'), 'utf8'));
const BE = process.env.BE_URL || 'http://127.0.0.1:3101';
const T = seed.users[0].token;
const bobId = seed.users[1].userId;

const JUNK = ['not-an-id', '../../etc/passwd', '%00', '0', '-1', '999999999999999999999', 'a'.repeat(300)];

const probes = [];
for (const j of JUNK) {
  probes.push([`GET /api/users/${j}`, `GET`, `/api/users/${encodeURIComponent(j)}`]);
  probes.push([`GET /api/chats/${j}`, `GET`, `/api/chats/${encodeURIComponent(j)}`]);
  probes.push([`GET /api/chats/${j}/group-info`, `GET`, `/api/chats/${encodeURIComponent(j)}/group-info`]);
  probes.push([`GET /api/chats/${j}/scheduled`, `GET`, `/api/chats/${encodeURIComponent(j)}/scheduled`]);
  probes.push([`GET /api/keys/devices/${j}`, `GET`, `/api/keys/devices/${encodeURIComponent(j)}`]);
  probes.push([`GET /api/keys/pqxdh/bundle/${j}`, 'GET', `/api/keys/pqxdh/bundle/${bobId}/${encodeURIComponent(j)}`]);
  probes.push([`GET /api/keys/pqxdh/status/${j}`, `GET`, `/api/keys/pqxdh/status/${encodeURIComponent(j)}`]);
  probes.push([`PATCH /api/devices/${j}`, `PATCH`, `/api/devices/${encodeURIComponent(j)}`, '{"name":"x"}']);
  probes.push([`DELETE /api/devices/${j}`, `DELETE`, `/api/devices/${encodeURIComponent(j)}`]);
  probes.push([`POST /api/devices/${j}/verify`, `POST`, `/api/devices/${encodeURIComponent(j)}/verify`, '{}']);
  probes.push([`GET /api/sessions/${j}`, `GET`, `/api/sessions/${encodeURIComponent(j)}`]);
  probes.push([`GET /api/chats/invite/${j}`, 'GET', `/api/chats/invite/${encodeURIComponent(j)}`]);
}
// query-параметры
for (const q of ["?query=query%25'+--", '?q=<script>', '?limit=abc', '?limit=-5', '?limit=99999999999999999999']) {
  probes.push([`GET /api/users/search${q}`, 'GET', `/api/users/search${q}`]);
  probes.push([`GET /api/devices/pending-verifications${q}`, 'GET', `/api/devices/pending-verifications${q}`]);
  probes.push([`GET /api/users/me/devices${q}`, 'GET', `/api/users/me/devices${q}`]);
  probes.push([`GET /api/chats${q}`, 'GET', `/api/chats${q}`]);
}

let bad = 0;
for (const [name, method, path, body] of probes) {
  const m = method;
  const res = await fetch(`${BE}${path}`, {
    method: m,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${T}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  await res.text().catch(() => '');
  const code = res.status;
  if (code >= 500) {
    bad++;
    console.log(`!!! 5xx  [${code}] ${m} ${path}`);
  } else if (code === 401 || code === 403) {
    // аутентификация сработала раньше валидации — приемлемо, но заметим
  }
}
console.log(`\nитог: ${bad} ответов 5xx из ${probes.length} проб`);

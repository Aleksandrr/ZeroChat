#!/usr/bin/env node
// =============================================================================
// gen-plan.mjs — генерирует план ZAP Automation Framework (iter66).
//
// План: 2 контекста (backend :3101, frontend :4173) → spider ×2 →
// requestor (все эндпоинты; аутентифицированные — с Bearer сида; плюс
// дженк-пробы невалидных path/query-параметров для верификации 4xx-контракта)
// → passiveScan-wait → activeScan ×2 (Insane/Low) → отчёты в qa/zap/out/.
//
// Требует: qa/zap/out/seed.json (node qa/zap/seed.mjs).
// Запуск: node qa/zap/gen-plan.mjs [title]
// =============================================================================
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = join(ROOT, 'qa', 'zap', 'out');

const BE = process.env.BE_URL || 'http://127.0.0.1:3101';
const FE = process.env.FE_URL || 'http://127.0.0.1:4173';
const TITLE = process.argv[2] || `ZeroChat ZAP scan (iter66)`;

const seed = JSON.parse(readFileSync(join(OUT, 'seed.json'), 'utf8'));
const alice = seed.users[0];
const bob = seed.users[1];
const AUTH = `"Authorization: Bearer ${alice.token}"`;

// --- requestor-пробы ----------------------------------------------------------
// fmt: [name, method, path, auth?, body?]
const reqs = [
  ['GET /api/health', 'GET', '/api/health'],
  ['GET /api/health/detailed', 'GET', '/api/health/detailed'],
  ['GET /api/version', 'GET', '/api/version'],
  ['GET /api/auth/registration-status', 'GET', '/api/auth/registration-status'],
  ['POST /api/auth/login (bad creds)', 'POST', '/api/auth/login', false, '{"username":"nonexistent_zap","password":"wrong"}'],
  ['POST /api/auth/register (fuzz name)', 'POST', '/api/auth/register', false, '{"username":"zap_fuzz_reg","password":"Zap#Fuzz123","displayName":"Zap Fuzz"}'],
  ['POST /api/auth/refresh (empty)', 'POST', '/api/auth/refresh', false, '{}'],
  ['POST /api/auth/refresh-device (empty)', 'POST', '/api/auth/refresh-device', false, '{}'],
  ['POST /api/auth/logout', 'POST', '/api/auth/logout', false, '{}'],
  ['GET /api/auth/sessions', 'GET', '/api/auth/sessions', true],
  ['GET /api/me', 'GET', '/api/me', true],
  ['GET /api/users/me/devices', 'GET', '/api/users/me/devices', true],
  ['GET /api/users/search?q=zap', 'GET', '/api/users/search?q=zap', true],
  [`GET /api/users/${bob.userId}`, 'GET', `/api/users/${bob.userId}`, true],
  ['PATCH /api/users/me', 'PATCH', '/api/users/me', true, '{"displayName":"Zap Seed Alice (scan)"}'],
  ['GET /api/devices', 'GET', '/api/devices', true],
  ['GET /api/devices/pending-verifications', 'GET', '/api/devices/pending-verifications', true],
  ['GET /api/devices/backup-codes/status', 'GET', '/api/devices/backup-codes/status', true],
  ['PATCH /api/devices/junk-id', 'PATCH', '/api/devices/not-an-id', true, '{"name":"zap-fuzz"}'],
  ['POST /api/devices/junk-id/verification-code', 'POST', '/api/devices/not-an-id/verification-code', true],
  ['POST /api/devices/junk-id/verify', 'POST', '/api/devices/not-an-id/verify', true],
  ['POST /api/devices/junk-id/verify-backup-code', 'POST', '/api/devices/not-an-id/verify-backup-code', true, '{"code":"00000000"}'],
  ['POST /api/devices/backup-codes', 'POST', '/api/devices/backup-codes', true],
  ['GET /api/chats', 'GET', '/api/chats', true],
  ['GET /api/chats/junk-id', 'GET', '/api/chats/not-an-id', true],
  ['GET /api/chats/junk-id/group-info', 'GET', '/api/chats/not-an-id/group-info', true],
  ['GET /api/chats/junk-id/scheduled', 'GET', '/api/chats/not-an-id/scheduled', true],
  ['GET /api/chats/invite/invalid-code', 'GET', '/api/chats/invite/invalid-code', true],
  ['POST /api/chats', 'POST', '/api/chats', true, `{"targetUserId":"${bob.userId}"}`],
  ['POST /api/chats/group', 'POST', '/api/chats/group', true, '{"name":"Zap Scan Group 2"}'],
  [`GET /api/keys/devices/${bob.userId}`, 'GET', `/api/keys/devices/${bob.userId}`, true],
  [`GET /api/keys/pqxdh/status/${bob.userId}`, 'GET', `/api/keys/pqxdh/status/${bob.userId}`, true],
  ['GET /api/keys/pqxdh/bundle junk device', 'GET', `/api/keys/pqxdh/bundle/${bob.userId}/not-a-number`, true],
  ['GET /api/keys/pqxdh/bundle numeric device', 'GET', `/api/keys/pqxdh/bundle/${bob.userId}/999999`, true],
  ['POST /api/keys/check-signal-device-id', 'POST', '/api/keys/check-signal-device-id', true, '{"deviceId":"999999"}'],
  ['POST /api/keys/pqxdh/one-time (junk)', 'POST', '/api/keys/pqxdh/one-time', true, '{"deviceId":"not-a-number"}'],
  ['POST /api/keys/pqxdh/publish (junk device)', 'POST', '/api/keys/pqxdh/publish', true, '{"deviceId":"not-a-number","signedPreKey":{"keyId":"x","publicKey":"x","signature":"x"}}'],
  ['GET /api/sessions', 'GET', '/api/sessions', true],
  ['POST /api/calls/token', 'POST', '/api/calls/token', true, '{}'],
  ['POST /api/calls/livekit/token', 'POST', '/api/calls/livekit/token', true, '{}'],
  [`POST /api/chats/junk-id/read`, 'POST', '/api/chats/not-an-id/read', true, '{}'],
  [`POST /api/chats/junk-id/leave`, 'POST', '/api/chats/not-an-id/leave', true],
  // sql-подобные и traversal-пробы в path/query — верификация контракта 4xx
  ['GET /api/users?q=sql-probe', 'GET', "/api/users/search?q=query%25%27%20--", true],
  ['GET /api/devices/pending-verifications?query=sql', 'GET', "/api/devices/pending-verifications?query=query%25%27%20AND%201%3D1%20--", true],
  ['GET /api/users/me/devices?query=sql', 'GET', "/api/users/me/devices?query=query%20OR%201%3D1%20--", true],
  ['GET traversal path', 'GET', '/api/chats/..%2f..%2f..%2fetc%2fpasswd', true],
  ['GET encoded traversal user', 'GET', '/api/users/%2e%2e%2f%2e%2e%2fetc%2fpasswd', true],
];

function requestorBlock() {
  const lines = [];
  for (const [name, method, path, auth, body] of reqs) {
    lines.push(`      - url: ${BE}${path}`);
    lines.push(`        name: ${name}`);
    lines.push(`        method: ${method}`);
    lines.push('        headers:');
    lines.push('          - "Content-Type: application/json"');
    if (auth) lines.push(`          - ${AUTH}`);
    if (body) lines.push(`        data: '${body.replace(/'/g, "''")}'`);
  }
  return lines.join('\n');
}

// --- alert-filters (iter71): машиночитаемый триаж верифицированных находок ----
// Каждый фильтр гасит/понижает находку ТОЛЬКО в жёстко заданном скоупе
// (ruleId + context + parameter/url). Эмпирика и обоснования:
// qa/zap/TRIAGE-iter66.md, TRIAGE-iter70.md, TRIAGE-iter71.md.
function alertFilterBlock() {
  const filters = [
    // 40018 SQL Injection — ЛОЖНОЕ СРАБАТЫВАНИЕ (iter66 + iter70, эмпирика):
    // параметр `query` не читается ни одним эндпоинтом (ZAP appendQueryParam
    // добавляет его сам); ответ без параметра и с SQLi-пробой байт-в-байт
    // идентичен; Prisma параметризует все запросы. КАВИТО: если в API
    // появится реальный параметр `query` — фильтр снять и перепроверить.
    { ruleId: '40018', newRisk: 'False Positive', context: 'zerochat-backend', parameter: 'query' },
    // 10096 Timestamp Disclosure — ЛС: константы инициализации SHA-256
    // (0x6a09e667 = 1779033703 попадает в unix-диапазон) в крипточанке
    // бандла; это не утечка временных меток.
    { ruleId: '10096', newRisk: 'False Positive', context: 'zerochat-frontend', url: `${FE}/assets/.*`, urlRegex: true },
    // 10027 Suspicious Comments — ЛС: триггеры — значения Tailwind CSS
    // (select:["none","text"]) и строки QueryClient внутри минифицированного
    // кода; terser comments:false — комментариев в бандле ноль.
    { ruleId: '10027', newRisk: 'False Positive', context: 'zerochat-frontend', url: `${FE}/assets/.*`, urlRegex: true },
    // 10055 CSP: style-src unsafe-inline — ПРИНЯТЫЙ РИСК (TRIAGE-iter66):
    // script-src строго 'self'; inline-стили — рантайм-позиционирование
    // Radix/shadcn + Tailwind (динамические left/top — хэши невозможны);
    // пересмотр при SSR. Понижен до Info — находка остаётся видимой в отчёте.
    // (regex `(/.*)?` покрывает и корень без слэша — iter71: `4173/.*` его
    // пропускал, один инстанс оставался Medium)
    { ruleId: '10055', newRisk: 'Info', context: 'zerochat-frontend', url: `${FE}(/.*)?`, urlRegex: true },
  ];
  const lines = ['  - type: alertFilter', '    parameters:', '      deleteGlobalAlerts: true', '    alertFilters:'];
  for (const f of filters) {
    lines.push(`      - ruleId: "${f.ruleId}"`);
    lines.push(`        newRisk: "${f.newRisk}"`);
    lines.push(`        context: ${f.context}`);
    if (f.parameter) lines.push(`        parameter: "${f.parameter}"`);
    if (f.url) {
      lines.push(`        url: "${f.url}"`);
      lines.push(`        urlRegex: true`);
    }
  }
  return lines.join('\n');
}

const plan = `# Сгенерировано gen-plan.mjs (${new Date().toISOString()})
env:
  contexts:
    - name: zerochat-backend
      # стартовая точка — живой эндпоинт (корень :3101 отдаёт 404 — это API-сервер)
      urls: [${BE}/api/health]
      includePaths: ["${BE}/.*"]
    - name: zerochat-frontend
      urls: [${FE}]
      includePaths: ["${FE}/.*"]
  parameters:
    failOnError: false
    failOnWarning: false
    progressToStdout: true

jobs:
${alertFilterBlock()}
  - type: spider
    parameters:
      context: zerochat-backend
      maxDuration: 5
      threadCount: 4
  - type: spider
    parameters:
      context: zerochat-frontend
      maxDuration: 5
      threadCount: 4
  - type: requestor
    requests:
${requestorBlock()}
  - type: passiveScan-wait
    parameters:
      maxDuration: 2
  - type: activeScan
    parameters:
      context: zerochat-backend
      addQueryParam: true
      scanHeadersAllRequests: true
      maxAlertsPerRule: 10
    policyDefinition:
      defaultStrength: Insane
      defaultThreshold: Low
  - type: activeScan
    parameters:
      context: zerochat-frontend
      addQueryParam: true
      scanHeadersAllRequests: true
      maxAlertsPerRule: 10
    policyDefinition:
      defaultStrength: Insane
      defaultThreshold: Low
  - type: report
    parameters:
      template: traditional-html
      reportDir: ${OUT}
      reportFile: zap-scan-html
      reportTitle: "${TITLE}"
  - type: report
    parameters:
      template: traditional-md
      reportDir: ${OUT}
      reportFile: zap-scan-md
      reportTitle: "${TITLE}"
  - type: report
    parameters:
      template: sarif-json
      reportDir: ${OUT}
      reportFile: zap-scan-sarif
      reportTitle: "${TITLE}"
  - type: report
    parameters:
      template: traditional-json
      reportDir: ${OUT}
      reportFile: zap-scan-json
      reportTitle: "${TITLE}"
`;

writeFileSync(join(OUT, 'zap-plan.yaml'), plan);
console.log(`plan OK: ${join(OUT, 'zap-plan.yaml')} (${reqs.length} requestor probes)`);

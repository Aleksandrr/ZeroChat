// DAST main phase: PayloadsAllTheThings-style payload testing against
// the running zerochat backend (production mode, zerochat_dast DB).
// Usage: node scripts/dast/dast-main.mjs
import { createRequire } from 'node:module';
import http from 'node:http';
import { randomBytes } from 'node:crypto';

const require = createRequire(new URL('../../package.json', import.meta.url));
const WebSocket = require('ws');

const BASE = 'http://127.0.0.1:3101';
const HOST = '127.0.0.1';
const PORT = 3101;
const TS = Date.now().toString(36);
const results = [];

function report(category, name, status, details = '') {
  results.push({ category, name, status, details: String(details).slice(0, 400) });
  const icon = { PASS: '✔', VULN: '!!!', INFO: '·', FAIL: '??:' }[status] ?? '?';
  console.log(`${icon} [${status}] ${category} :: ${name} ${details ? '— ' + String(details).slice(0, 220) : ''}`);
}

async function req(method, path, { body, headers = {}, token, rawBody } = {}) {
  const h = { ...headers };
  if (body !== undefined || rawBody !== undefined) h['content-type'] = h['content-type'] ?? 'application/json';
  if (token) h.authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, {
    method,
    headers: h,
    body: rawBody ?? (body !== undefined ? JSON.stringify(body) : undefined),
    redirect: 'manual',
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, headers: res.headers, text, json };
}

// Raw-path HTTP request (fetch normalizes paths; http.request sends as-is)
function rawHttp(path, { method = 'GET', headers = {} } = {}) {
  return new Promise((resolve) => {
    const r = http.request({ host: HOST, port: PORT, path, method, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode, body: data.slice(0, 200) }));
    });
    r.on('error', (e) => resolve({ status: -1, body: e.message }));
    r.end();
  });
}

// WS helper: resolve on first message or close with code
function wsProbe(token, expectClose = true, timeoutMs = 6000) {
  return new Promise((resolve) => {
    const url = token === null ? `ws://${HOST}:${PORT}/ws` : `ws://${HOST}:${PORT}/ws?token=${encodeURIComponent(token)}`;
    const ws = new WebSocket(url);
    const out = { closed: null, messages: [], error: null };
    const timer = setTimeout(() => { try { ws.terminate(); } catch {} resolve(out); }, timeoutMs);
    ws.on('message', (d) => { out.messages.push(d.toString().slice(0, 300)); if (!expectClose) { clearTimeout(timer); try { ws.close(); } catch {} resolve(out); } });
    ws.on('close', (code, reason) => { out.closed = { code, reason: reason?.toString() }; clearTimeout(timer); resolve(out); });
    ws.on('error', (e) => { out.error = e.message; });
  });
}

function b64url(o) { return Buffer.from(JSON.stringify(o)).toString('base64url'); }

const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

async function main() {
  // ================= USERS =================
  const aliceU = `da${TS}a`, bobU = `db${TS}b`, carolU = `dc${TS}c`;
  // '1' guarantees a digit: TS is base-36 and is all-letters ~7% of runs,
  // which the password policy (isPasswordStrong) would reject.
  const PASSWD = `Dast!Pass1${TS}`;

  let r = await req('POST', '/api/auth/register', { body: { username: aliceU, password: PASSWD, displayName: `<img src=x onerror=alert(1)> ${TS}` } });
  if (r.status !== 200) return report('SETUP', 'register alice', 'FAIL', r.text);
  const alice = { token: r.json.data.accessToken, id: r.json.user.id, deviceId: r.json.data.deviceId, refresh: null };

  r = await req('POST', '/api/auth/register', { body: { username: bobU, password: PASSWD } });
  if (r.status !== 200) return report('SETUP', 'register bob', 'FAIL', r.text);
  const bob = { token: r.json.data.accessToken, id: r.json.user.id, deviceId: r.json.data.deviceId };

  r = await req('POST', '/api/auth/register', { body: { username: carolU, password: PASSWD } });
  if (r.status !== 200) return report('SETUP', 'register carol', 'FAIL', r.text);
  const carol = { token: r.json.data.accessToken, id: r.json.user.id, deviceId: r.json.data.deviceId };

  r = await req('POST', '/api/auth/login', { body: { username: bobU, password: PASSWD, deviceId: bob.deviceId } });
  bob.refresh = r.json?.refreshToken ?? null;
  report('SETUP', 'users registered/logged in', 'PASS', `${aliceU}, ${bobU}, ${carolU}`);

  // alice -> bob private chat
  r = await req('POST', '/api/chats', { body: { contactUsername: bobU }, token: alice.token });
  const chatId = r.json?.data?.chatId;
  if (!chatId) return report('SETUP', 'create private chat', 'FAIL', r.text);
  report('SETUP', 'private chat created', 'PASS', chatId);

  // ================= T1 SECURITY HEADERS =================
  r = await req('GET', '/api/health');
  const h = r.headers;
  const hdr = (k) => h.get(k);
  report('HEADERS', 'CSP', hdr('content-security-policy') ? 'PASS' : 'VULN', (hdr('content-security-policy') || 'MISSING').slice(0, 160));
  report('HEADERS', 'X-Content-Type-Options', hdr('x-content-type-options') === 'nosniff' ? 'PASS' : 'VULN', hdr('x-content-type-options') || 'MISSING');
  report('HEADERS', 'X-Frame-Options / frame-ancestors', (hdr('x-frame-options') || hdr('content-security-policy')?.includes('frame-ancestors')) ? 'PASS' : 'VULN', hdr('x-frame-options') || 'CSP frame-ancestors');
  report('HEADERS', 'COOP', hdr('cross-origin-opener-policy') ? 'PASS' : 'INFO', hdr('cross-origin-opener-policy') || 'MISSING');
  report('HEADERS', 'CORP', hdr('cross-origin-resource-policy') ? 'PASS' : 'INFO', hdr('cross-origin-resource-policy') || 'MISSING');
  report('HEADERS', 'HSTS', hdr('strict-transport-security') ? 'INFO' : 'INFO', hdr('strict-transport-security') || 'absent (http DAST; enable at proxy)');

  // ================= T2 CORS =================
  r = await req('GET', '/api/health', { headers: { origin: 'https://evil.example' } });
  const acao = r.headers.get('access-control-allow-origin');
  report('CORS', 'ACAO for foreign origin', (acao === 'http://localhost:3000' || acao === null) ? 'PASS' : 'VULN', `ACAO=${acao}`);
  r = await req('GET', '/api/health', { headers: { origin: 'https://evil.example' } });
  const acao2 = r.headers.get('access-control-allow-origin');
  report('CORS', 'no reflection of attacker origin', acao2 !== 'https://evil.example' ? 'PASS' : 'VULN', `ACAO=${acao2}`);
  report('CORS', 'credentials flag', r.headers.get('access-control-allow-credentials') === 'true' ? 'INFO (fixed origin, ok)' : 'INFO', r.headers.get('access-control-allow-credentials'));

  // ================= T3 SQLi (PATT: SQL Injection) =================
  const sqliPayloads = [
    `' OR 1=1 --`,
    `" OR ""=""`,
    `' OR '1'='1`,
    `admin'--`,
    `' UNION SELECT NULL,NULL,NULL --`,
    `'; DROP TABLE users; --`,
    `' OR pg_sleep(5) --`,
  ];
  for (const p of sqliPayloads) {
    const t0 = Date.now();
    r = await req('POST', '/api/auth/login', { body: { username: p, password: p } });
    const dt = Date.now() - t0;
    report('SQLI', `login ${JSON.stringify(p).slice(0, 32)}`, r.status === 401 ? 'PASS' : 'VULN', `status=${r.status} ${dt}ms`);
  }
  // contactUsername (chat creation)
  r = await req('POST', '/api/chats', { body: { contactUsername: `' OR 1=1 --` }, token: alice.token });
  report('SQLI', 'contactUsername injection', r.status !== 500 && r.json?.success !== true ? 'PASS' : 'VULN', `status=${r.status} msg=${(r.json?.message || '').slice(0, 80)}`);
  // register username injection
  r = await req('POST', '/api/auth/register', { body: { username: `'; DROP TABLE users; --`, password: PASSWD } });
  report('SQLI', 'register username injection', r.status === 400 ? 'PASS' : 'VULN', `status=${r.status}`);

  // ================= T4 JWT attacks (PATT: JSON Web Token) =================
  const noneToken = `${b64url({ alg: 'none', typ: 'JWT' })}.${b64url({ userId: alice.id, username: aliceU, deviceId: alice.deviceId, role: 'ADMIN', exp: 9999999999 })}.`;
  r = await req('GET', '/api/auth/me', { token: noneToken });
  report('JWT', 'alg=none token', r.status === 401 ? 'PASS' : 'VULN', `status=${r.status}`);

  // self-signed HS256 with wrong secret
  const { createHmac } = await import('node:crypto');
  const wrongHead = b64url({ alg: 'HS256', typ: 'JWT' });
  const wrongPay = b64url({ userId: alice.id, username: aliceU, deviceId: alice.deviceId, role: 'ADMIN', exp: 9999999999 });
  const wrongSig = createHmac('sha256', 'wrong-secret').update(`${wrongHead}.${wrongPay}`).digest('base64url');
  r = await req('GET', '/api/auth/me', { token: `${wrongHead}.${wrongPay}.${wrongSig}` });
  report('JWT', 'HS256 forged (wrong key)', r.status === 401 ? 'PASS' : 'VULN', `status=${r.status}`);

  // signature tamper
  const t = alice.token.split('.');
  t[2] = (t[2].slice(0, -2) + (t[2].endsWith('aa') ? 'bb' : 'aa'));
  r = await req('GET', '/api/auth/me', { token: t.join('.') });
  report('JWT', 'tampered signature', r.status === 401 ? 'PASS' : 'VULN', `status=${r.status}`);

  // valid token sanity
  r = await req('GET', '/api/auth/me', { token: alice.token });
  report('JWT', 'valid token sanity', r.status === 200 ? 'PASS' : 'FAIL', `status=${r.status}`);

  // role escalation attempt via none-token with role ADMIN (covered) — also check me() never returns role
  r = await req('GET', '/api/auth/me', { token: alice.token });
  report('JWT', 'no role in user payload', r.json?.user?.role === undefined ? 'PASS' : 'INFO', JSON.stringify(r.json?.user || {}).slice(0, 120));

  // ================= T5 IDOR (PATT: Insecure Direct Object References) =================
  r = await req('GET', `/api/chats/${chatId}`, { token: carol.token });
  report('IDOR', 'carol reads alice-bob chat', (r.status === 403 || r.status === 404) ? 'PASS' : 'VULN', `status=${r.status}`);

  r = await req('GET', '/api/auth/sessions', { token: alice.token });
  const aliceSessionId = r.json?.sessions?.[0]?.id;
  r = await req('DELETE', `/api/auth/sessions/${aliceSessionId}`, { token: carol.token });
  report('IDOR', 'carol revokes alice session', (r.status === 403 || r.status === 404) ? 'PASS' : 'VULN', `status=${r.status} msg=${(r.json?.message || '').slice(0, 60)}`);

  r = await req('GET', '/api/devices', { token: carol.token });
  const foreign = JSON.stringify(r.json || {}).includes(alice.deviceId);
  report('IDOR', 'carol device list isolation', !foreign ? 'PASS' : 'VULN', `status=${r.status}`);

  r = await req('POST', '/api/keys/sender-key/distribute', { body: { chatId, distribution: { chainKey: 'QUJDRA==', sigPub: 'B' + 'A'.repeat(42), sigPriv: 'Q' + 'A'.repeat(42) } }, token: carol.token });
  report('IDOR', 'carol distributes sender-key into foreign chat', r.status === 200 && r.json?.success ? 'VULN' : 'PASS', `status=${r.status} msg=${(r.json?.message || r.text).slice(0, 90)} — нет проверки участия в чате`);

  r = await req('POST', '/api/keys/sender-key/request', { body: { chatId, senderUserId: alice.id }, token: carol.token });
  report('IDOR', 'carol requests sender-key of foreign chat', r.status === 403 ? 'PASS' : (r.status === 404 ? 'PASS' : 'VULN'), `status=${r.status}`);

  r = await req('GET', `/api/keys/pqxdh/status/${alice.id}`, { token: carol.token });
  report('IDOR', 'prekey status enumeration (design)', r.status === 200 ? 'INFO' : 'INFO', `status=${r.status} — данные нужны для установления сессии (Signal), userId = UUID`);

  r = await req('GET', `/api/keys/devices/${alice.id}`, { token: carol.token });
  report('IDOR', 'identity keys enumeration (design)', r.status === 200 ? 'INFO' : 'INFO', `status=${r.status} — публичные identity-ключи, by-design`);

  r = await req('GET', `/api/chats/${chatId}/group-info`, { token: carol.token });
  report('IDOR', 'group-info isolation', (r.status === 403 || r.status === 404) ? 'PASS' : 'VULN', `status=${r.status}`);

  // ================= T6 Stored XSS (PATT: XSS) =================
  r = await req('GET', `/api/chats/${chatId}`, { token: alice.token });
  const dn = JSON.stringify(r.json || {});
  report('XSS', 'displayName stored raw', dn.includes('<img src=x') ? 'INFO' : 'INFO', 'хранится как есть; React экранирует при рендере (no dangerouslySetInnerHTML); рекомендация — санитайзить на входе');

  r = await req('POST', '/api/chats/group', { body: { name: `<svg onload=alert(1)>`, participants: [bobU] }, token: alice.token });
  const groupId = r.json?.data?.chatId;
  if (groupId) {
    r = await req('GET', `/api/chats/${groupId}`, { token: alice.token });
    report('XSS', 'group chat name stored raw', (r.json?.data?.name || '').includes('<svg') ? 'INFO' : 'PASS', 'React-escaped на клиенте; CSP без unsafe-inline для script — двойная защита');
  } else {
    report('XSS', 'group chat name stored raw', 'FAIL', r.text.slice(0, 120));
  }

  // ================= T7 Path traversal (PATT: Directory Traversal) =================
  const travPaths = [
    '/api/../../etc/passwd',
    '/api/chats/../../../../etc/passwd',
    '/api/keys/pqxdh/bundle/..%2f..%2f..%2fetc%2fpasswd/1',
    '/api/storage/quota/..%2F..%2F..%2Fetc%2Fpasswd',
    '/api/chats/%2e%2e/%2e%2e/etc/passwd',
    '/etc/passwd',
  ];
  for (const p of travPaths) {
    const res = await rawHttp(p);
    const leaked = res.body?.includes('root:') ?? false;
    report('TRAVERSAL', `GET ${p.slice(0, 48)}`, leaked ? 'VULN' : 'PASS', `status=${res.status} ${res.body?.slice(0, 60)}`);
  }

  // ================= T8 CSRF / Origin (PATT: CSRF) =================
  r = await req('POST', '/api/auth/login', { body: { username: aliceU, password: 'wrong' }, headers: { origin: 'https://evil.example' } });
  report('CSRF', 'foreign Origin POST', r.status === 403 ? 'PASS' : 'VULN', `status=${r.status} ${JSON.stringify(r.json).slice(0, 90)}`);
  r = await req('POST', '/api/auth/login', { body: { username: aliceU, password: 'wrong' }, headers: { origin: 'http://localhost:3000' } });
  report('CSRF', 'allowed Origin POST', r.status === 401 ? 'PASS' : 'INFO', `status=${r.status}`);
  r = await req('POST', '/api/auth/login', { body: { username: aliceU, password: 'wrong' } });
  report('CSRF', 'no-Origin POST (mobile/curl design)', r.status === 401 ? 'PASS' : 'INFO', `status=${r.status}`);

  // ================= T9 Prototype pollution / mass assignment =================
  const raw = `{"username":"dx${TS}x","password":"${PASSWD}","__proto__":{"role":"ADMIN"},"role":"ADMIN","constructor":{"prototype":{"isAdmin":true}}}`;
  r = await req('POST', '/api/auth/register', { rawBody: raw });
  const tok = r.json?.data?.accessToken;
  report('PROTO', '__proto__ in JSON body', r.status === 200 ? 'PASS' : 'INFO', `register status=${r.status}`);
  if (tok) {
    r = await req('GET', '/api/auth/me', { token: tok });
    report('PROTO', 'no injected role survives', r.json?.user?.role === undefined && r.json?.user?.isAdmin === undefined ? 'PASS' : 'VULN', JSON.stringify(r.json?.user || {}).slice(0, 120));
  }

  // ================= T10 Enumeration / timing =================
  r = await req('POST', '/api/auth/register', { body: { username: aliceU, password: PASSWD } });
  report('ENUM', 'duplicate username register', r.status === 400 && /exists/i.test(r.json?.message || '') ? 'INFO' : 'PASS', `status=${r.status} msg=${(r.json?.message || '').slice(0, 60)} (username-enumeration, LOW — ПРИНЯТЫЙ риск R-11: UX требует честный ответ при выборе имени; компенсации в security.md)`);

  // Timing oracle: compare FIRST-ATTEMPT logins only. The brute-force
  // guard (login-guard.ts) adds a progressive per-username sleep after
  // failures, so a multi-attempt probe would measure the guard, not the
  // enumeration signal (both existing and ghost names accumulate the
  // same sleep — the guard is username-keyed, not user-existence-keyed).
  const timesExist = [], timesGhost = [];
  for (let i = 0; i < 3; i++) {
    // Fresh existing user per round → zero failure history.
    const u = await req('POST', '/api/auth/register', { body: { username: `dast_t${TS}_${i}`, password: 'Sup3rSecret!' } });
    if (u.status !== 200) { report('ENUM', 'timing setup', 'FAIL', u.text.slice(0, 80)); break; }
    let t0 = Date.now();
    await req('POST', '/api/auth/login', { body: { username: `dast_t${TS}_${i}`, password: 'wrong-password' } });
    timesExist.push(Date.now() - t0);
    t0 = Date.now();
    await req('POST', '/api/auth/login', { body: { username: `ghost${TS}_${i}`, password: 'wrong-password' } });
    timesGhost.push(Date.now() - t0);
  }
  const delta = med(timesExist) - med(timesGhost);
  report('ENUM', 'login timing oracle', delta > 40 ? 'VULN' : 'PASS', `median existing=${med(timesExist)}ms ghost=${med(timesGhost)}ms delta=${delta}ms (argon2 vs dummy-verify, iter #24)`);
  // Brute-force protection sanity: repeated failures on one name must
  // grow the response time (progressive square sleep, login-guard.ts).
  const bf = [];
  for (let i = 0; i < 3; i++) {
    const t0 = Date.now();
    await req('POST', '/api/auth/login', { body: { username: `dast_bf${TS}`, password: 'wrong-password' } });
    bf.push(Date.now() - t0);
  }
  report('ENUM', 'login brute-force backoff', bf[2] > bf[0] ? 'PASS' : 'INFO', `attempts 1/3: ${bf[0]}/${bf[2]}ms`);

  // ================= T11 Refresh rotation / leak detection =================
  if (bob.refresh) {
    r = await req('POST', '/api/auth/refresh', { token: bob.refresh });
    const first = r.status;
    const newTok = r.json?.data?.accessToken;
    r = await req('POST', '/api/auth/refresh', { token: bob.refresh });
    report('TOKENS', 'rotation + replay detection', first === 200 && (r.status === 401 && /SECURITY_ALERT|revoked/i.test(r.text)) ? 'PASS' : 'FAIL', `first=${first} replay=${r.status} ${r.text.slice(0, 120)}`);
    r = await req('GET', '/api/auth/me', { token: newTok });
    report('TOKENS', 'new access token works', r.status === 200 ? 'PASS' : 'FAIL', `status=${r.status}`);
  }

  // ================= T12 Info disclosure =================
  r = await req('GET', '/api/health/detailed');
  report('INFO', '/api/health/detailed unauthenticated', r.status === 200 ? 'INFO' : 'PASS', `status=${r.status} ${r.text.slice(0, 180)}`);
  r = await req('GET', '/api/version');
  report('INFO', '/api/version', 'INFO', `status=${r.status} ${r.text.slice(0, 140)}`);
  r = await req('GET', '/metrics');
  report('INFO', '/metrics unauthenticated', r.status === 401 ? 'PASS' : 'VULN', `status=${r.status}`);
  r = await req('GET', '/metrics', { token: alice.token });
  report('INFO', '/metrics with JWT', r.status === 200 ? 'PASS' : 'INFO', `status=${r.status}`);
  r = await req('GET', '/api/nonexistent');
  report('INFO', '404 handler', 'INFO', `status=${r.status} ${r.text.slice(0, 100)}`);

  // ================= T13 Body limits / DoS =================
  const big = { username: 'a'.repeat(2 * 1024 * 1024), password: 'b' };
  r = await req('POST', '/api/auth/login', { body: big });
  report('DOS', '2MB JSON body', (r.status === 413 || r.status === 400) ? 'PASS' : 'VULN', `status=${r.status}`);
  r = await req('POST', '/api/auth/login', { rawBody: '{invalid json'.repeat(1) });
  report('DOS', 'malformed JSON', r.status === 400 ? 'PASS' : 'INFO', `status=${r.status}`);

  // ================= T14 Cookie flags =================
  const res = await fetch(BASE + '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: carolU, password: PASSWD, deviceId: carol.deviceId }) });
  const setc = res.headers.get('set-cookie') || '';
  report('COOKIE', 'Set-Cookie flags', /httponly/i.test(setc) && /secure/i.test(setc) && /samesite/i.test(setc) ? 'PASS' : 'INFO', setc.slice(0, 160));

  // ================= T15 WebSocket =================
  let w = await wsProbe(null);
  report('WS', 'no token connect', w.closed?.code === 4001 ? 'PASS' : 'VULN', `close=${JSON.stringify(w.closed)}`);
  w = await wsProbe('garbage.token.value');
  report('WS', 'garbage token connect', w.closed?.code === 4002 ? 'PASS' : 'VULN', `close=${JSON.stringify(w.closed)}`);

  // The server gates the WS handshake on a published prekey bundle
  // (SIGNAL_DEVICE_NOT_READY / 4003 otherwise) — publish a synthetic one
  // for alice first, mirroring the real client flow (see dast-followup).
  // X25519 public keys carry the libsignal 0x05 prefix (33 bytes) — the
  // server validates the format strictly (iter67 isPublicKey fix), so the
  // synthetic bundle must mirror the real wire shape.
  const x25519 = () => { const k = randomBytes(33); k[0] = 0x05; return k.toString('base64'); };
  const synthBundle = {
    deviceId: 1, registrationId: 1234,
    identityKeyPub: x25519(),
    signedPreKey: { id: 1, pub: x25519(), sig: randomBytes(64).toString('base64') },
    pqLastResortPreKey: { id: 1, pub: randomBytes(1184).toString('base64'), sig: randomBytes(64).toString('base64') },
    ecOneTimePreKeys: [{ id: 2, pub: x25519() }],
    pqOneTimePreKeys: [],
  };
  r = await req('POST', '/api/keys/pqxdh/publish', { body: synthBundle, token: alice.token });
  if (r.status !== 200) report('WS', 'prekey publish (setup)', 'FAIL', `status=${r.status} ${r.text.slice(0, 100)}`);

  // valid connection
  w = await wsProbe(alice.token, false);
  const hs = w.messages.find((m) => m.includes('handshake_ack'));
  report('WS', 'valid token handshake', hs ? 'PASS' : 'FAIL', (hs || 'no handshake').slice(0, 120));

  // WS: bad frames after auth
  const wsBad = new WebSocket(`ws://${HOST}:${PORT}/ws?token=${encodeURIComponent(alice.token)}`);
  await new Promise((res) => { wsBad.on('open', () => res()); wsBad.on('error', () => res()); setTimeout(() => res(), 5000); });
  await new Promise((res) => setTimeout(res, 300));
  try { wsBad.send('not-json{{{'); } catch {}
  try { wsBad.send(JSON.stringify({ type: 'command', timestamp: 1, id: 'x', payload: { command: 'unknown.cmd', payload: {} } })); } catch {}
  await new Promise((res) => setTimeout(res, 800));
  try { wsBad.close(); } catch {}

  // WS: bob second device (unverified, no keys)
  const bobDevice2 = `dev_dast2_${TS}`;
  r = await req('POST', '/api/auth/login', { body: { username: bobU, password: PASSWD, deviceId: bobDevice2 } });
  const needsVerify = r.json?.deviceNeedsVerification;
  const tok2 = r.json?.accessToken;
  w = await wsProbe(tok2);
  report('WS', 'unverified device connect', (needsVerify === true && w.closed?.code === 4003) ? 'PASS' : 'INFO', `needsVerification=${needsVerify} close=${JSON.stringify(w.closed)} (4003=no keys, 4004=unverified)`);

  // WS: per-user connection limit (10)
  let overLimit = 0; const socks = [];
  await Promise.all(Array.from({ length: 12 }, () => new Promise((res) => {
    const ws = new WebSocket(`ws://${HOST}:${PORT}/ws?token=${encodeURIComponent(alice.token)}`);
    ws.on('close', (code) => { if (code === 1013) overLimit++; res(); });
    ws.on('error', () => res());
    socks.push(ws);
    setTimeout(res, 3000);
  })));
  report('WS', 'per-user connection cap (10)', overLimit > 0 ? 'PASS' : 'INFO', `closed-1013 count=${overLimit}/12`);
  socks.forEach((s) => { try { s.terminate(); } catch {} });

  // health after WS abuse
  r = await req('GET', '/api/health');
  report('WS', 'server alive after abuse', r.status === 200 ? 'PASS' : 'VULN', `status=${r.status}`);

  // ================= SUMMARY =================
  const counts = results.reduce((acc, x) => { acc[x.status] = (acc[x.status] || 0) + 1; return acc; }, {});
  console.log('\n=== DAST MAIN PHASE SUMMARY ===');
  console.log(JSON.stringify(counts));
  const vulns = results.filter((x) => x.status === 'VULN');
  if (vulns.length) { console.log('--- VULNS ---'); vulns.forEach((v) => console.log(`${v.category}: ${v.name} — ${v.details.slice(0, 150)}`)); }
  const fs = await import('node:fs');
  // Machine-readable results live NEXT TO THE SCRIPT (scripts/dast/) —
  // never in a hardcoded workspace path, so the sweep is repo-portable
  // and CI can consume it.
  fs.writeFileSync(new URL('./dast-results-main.json', import.meta.url), JSON.stringify(results, null, 2));
}

main().catch((e) => { console.error('DAST script crashed:', e); process.exit(1); });
